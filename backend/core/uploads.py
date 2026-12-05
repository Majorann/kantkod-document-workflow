from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile

from fastapi import HTTPException, Request


MAX_PDF_BYTES = 100 * 1024 * 1024


@asynccontextmanager
async def staged_upload(request: Request, directory: Path, limit: int, label: str, magic: bytes):
    content_length = request.headers.get("content-length", "")
    too_large = f"Размер {label} превышает {limit // (1024 * 1024)} МБ."
    invalid = f"Файл не распознан как {label}."
    if content_length.isascii() and content_length.isdecimal() and (
        len(content_length) > 20 or int(content_length) > limit
    ):
        raise HTTPException(413, too_large)
    path = None
    size = 0
    header = bytearray()
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=directory, suffix=".part", delete=False) as temporary:
            path = Path(temporary.name)
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, too_large)
                header.extend(chunk[:max(0, len(magic) - len(header))])
                if len(header) == len(magic) and header != magic:
                    raise HTTPException(415, invalid)
                temporary.write(chunk)
        if not size and not magic:
            raise HTTPException(422, "Файл пуст.")
        if len(header) != len(magic):
            raise HTTPException(415, invalid)
        yield path
    finally:
        if path is not None:
            path.unlink(missing_ok=True)
