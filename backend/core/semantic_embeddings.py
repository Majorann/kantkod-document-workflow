import hashlib
import json
import logging
import os
from functools import lru_cache
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from typing import Iterable, Optional

from .ocr import ROOT


LOGGER = logging.getLogger(__name__)
MODEL_DIRECTORY = ROOT / "local" / "models" / "multilingual-e5-small"
INDEX_DIRECTORY = ROOT / "local" / "semantic-index"
MODEL_LOCK = Lock()
BATCH_SIZE = 16
EMBEDDING_SIZE = 384
INDEX_VERSION = b"multilingual-e5-small:v1\0"


class LocalEncoder:
    def __init__(self, model: Path, tokenizer: Path):
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.np = np
        self.tokenizer = Tokenizer.from_file(str(tokenizer))
        self.tokenizer.enable_truncation(max_length=512)
        self.tokenizer.enable_padding(pad_id=self.tokenizer.token_to_id("<pad>"), pad_token="<pad>")
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        self.session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self.inputs = {item.name for item in self.session.get_inputs()}
        digest = hashlib.sha256(INDEX_VERSION)
        digest.update(hashlib.sha256(tokenizer.read_bytes()).digest())
        with model.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(block)
        self.index_key = digest.digest()

    def encode(self, texts: tuple[str, ...], prefix: str):
        np = self.np
        batches = []
        for start in range(0, len(texts), BATCH_SIZE):
            batch = self.tokenizer.encode_batch([prefix + text for text in texts[start:start + BATCH_SIZE]])
            mask = np.array([tokens.attention_mask for tokens in batch], dtype=np.int64)
            inputs = {
                "input_ids": np.array([tokens.ids for tokens in batch], dtype=np.int64),
                "attention_mask": mask,
            }
            if "token_type_ids" in self.inputs:
                inputs["token_type_ids"] = np.zeros_like(mask)
            hidden, = self.session.run(["last_hidden_state"], inputs)
            pooled = (hidden * mask[:, :, None].astype(np.float32)).sum(axis=1) / mask.sum(axis=1)[:, None]
            norm = np.linalg.norm(pooled, axis=1, keepdims=True)
            if not np.all(np.isfinite(norm) & (norm > 0)):
                raise ValueError("Invalid embedding")
            batches.append((pooled / norm).astype(np.float32))
        return np.concatenate(batches, axis=0)

    @lru_cache(maxsize=32)
    def passages(self, texts: tuple[str, ...], *, require_storage: bool = False):
        np = self.np
        digest = hashlib.sha256(self.index_key)
        digest.update(json.dumps(texts, ensure_ascii=False).encode("utf-8"))
        path = INDEX_DIRECTORY / f"{digest.hexdigest()}.npy"
        try:
            with path.open("rb") as stream:
                stored = np.load(stream, allow_pickle=False)
            if (
                isinstance(stored, np.ndarray)
                and stored.dtype == np.float32
                and stored.shape == (len(texts), EMBEDDING_SIZE)
                and np.isfinite(stored).all()
            ):
                return stored
        except (OSError, ValueError, EOFError):
            pass

        vectors = self.encode(texts, "passage: ")
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False)
            temporary_path = Path(temporary.name)
            try:
                with temporary:
                    np.save(temporary, vectors, allow_pickle=False)
                temporary_path.replace(path)
            finally:
                temporary_path.unlink(missing_ok=True)
        except OSError:
            if require_storage:
                raise
            LOGGER.warning("Не удалось сохранить локальный семантический индекс.")
        return vectors


@lru_cache(maxsize=1)
def load_encoder(model: Path, tokenizer: Path) -> LocalEncoder:
    return LocalEncoder(model, tokenizer)


def configured_encoder() -> Optional[LocalEncoder]:
    directory = Path(os.getenv("KANTKOD_SEMANTIC_MODEL_DIR") or MODEL_DIRECTORY)
    model = directory / "model_quantized.onnx"
    tokenizer = directory / "tokenizer.json"
    if not model.is_file() or not tokenizer.is_file():
        return None
    return load_encoder(model, tokenizer)


def build_index(passages: Iterable[tuple[str, ...]]) -> int:
    with MODEL_LOCK:
        encoder = configured_encoder()
        if encoder is None:
            raise RuntimeError("Установите локальную модель для семантического поиска.")
        count = 0
        for texts in passages:
            encoder.passages(texts, require_storage=True)
            count += 1
        return count


def similarity_scores(question: str, passages: list[tuple[str, ...]]) -> Optional[list[list[float]]]:
    try:
        with MODEL_LOCK:
            encoder = configured_encoder()
            if encoder is None:
                return None
            query, = encoder.encode((question,), "query: ")
            return [(encoder.passages(texts) @ query).tolist() for texts in passages]
    except Exception as error:
        # A local inference failure must not make the library search unavailable.
        LOGGER.warning("Семантический поиск недоступен (%s). Используется поиск по словам.", type(error).__name__)
        return None
