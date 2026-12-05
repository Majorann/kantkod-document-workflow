import re
from pathlib import Path

from pydantic import Field, ValidationError

from ..core.library import library_path
from ..core.local_io import write_atomic
from ..core.ocr import recognize_image
from .models import ImageRecognition, StrictModel, Version


TEXT_TYPES = {"txt": "text/plain", "md": "text/markdown"}
IMAGE_TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg"}
IMAGE_MAGIC = {"png": b"\x89PNG\r\n\x1a\n", "jpg": b"\xff\xd8\xff", "jpeg": b"\xff\xd8\xff"}
MAX_TEXT_BYTES = 2 * 1024 * 1024
MAX_PASSAGES = 12_000
OCR_BOX = re.compile(r"<｜box｜>[^<]{0,120}<｜/box｜>")
OCR_REFERENCE = re.compile(r"<｜/?ref｜>")


class TextFileError(ValueError):
    pass


class ImageReading(StrictModel):
    version: Version
    status: ImageRecognition
    lines: list[str] = Field(max_length=MAX_PASSAGES)


def read_text_file(path: Path) -> str:
    with path.open("rb") as stream:
        raw = stream.read(MAX_TEXT_BYTES + 1)
    if len(raw) > MAX_TEXT_BYTES:
        raise TextFileError("Размер текстового файла превышает 2 МБ.")
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    try:
        text = raw.decode(encoding)
    except UnicodeError:
        raise TextFileError("Сохраните текстовый файл в UTF-8 или UTF-16 с BOM.") from None
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", text):
        raise TextFileError("В текстовом файле найдены двоичные данные.")
    return text


def image_reading_path(document_id: str) -> Path:
    return library_path().parent / "image-ocr" / (document_id + ".json")


def read_image_result(document_id: str, version: str) -> ImageReading | None:
    try:
        reading = ImageReading.model_validate_json(image_reading_path(document_id).read_bytes())
    except (OSError, ValidationError):
        return None
    return reading if reading.version == version else None


def save_image_result(document_id: str, reading: ImageReading) -> None:
    write_atomic(image_reading_path(document_id), reading.model_dump_json())


def make_image_reading(version: str, engine, lines: list[str], incomplete=False) -> ImageReading:
    incomplete = incomplete or len(lines) > MAX_PASSAGES
    lines = lines[:MAX_PASSAGES]
    has_text = any(line.strip() for line in lines)
    status = ImageRecognition(
        engine=engine,
        state=("partial" if incomplete else "ready") if has_text else "empty",
        reason=("Распознан только фрагмент изображения. Сверьте цитаты с оригиналом." if has_text and incomplete
                else "" if has_text else "OCR не нашёл читаемого текста."),
    )
    return ImageReading(version=version, lines=lines, status=status)


def recognize_locally(path: Path, format: str, version: str) -> ImageReading:
    try:
        return make_image_reading(version, "windows", recognize_image(path, format))
    except (OSError, RuntimeError, ValueError):
        return ImageReading(version=version, lines=[], status=ImageRecognition(
            engine="windows", state="failed", reason="Локальный OCR не смог прочитать изображение.",
        ))


def read_cloud_lines(text: str) -> list[str]:
    return OCR_REFERENCE.sub("", OCR_BOX.sub("\n", text)).splitlines()
