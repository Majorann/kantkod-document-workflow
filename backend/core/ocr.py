import argparse
import base64
import hashlib
import os
import re
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from time import monotonic
from typing import Optional

from pydantic import BaseModel, TypeAdapter

from .local_io import write_atomic


ROOT = Path(__file__).resolve().parents[2]
OCR_SCRIPT = Path(__file__).with_name("windows_ocr.ps1")


class RecognizedPage(BaseModel):
    number: int
    lines: list[str]
    bounds: list[list[float]] = []


class Fragment(BaseModel):
    fragment_id: str
    line: int
    text: str


class Page(BaseModel):
    number: int
    fragments: list[Fragment]


class DocumentOcr(BaseModel):
    source: str
    sha256: str
    engine: str = "windows-ocr"
    language: str = "ru"
    pages: list[Page]


class RecognitionInterrupted(Exception):
    pass


def check_interrupted(cancel: Optional[Event]) -> None:
    if cancel is not None and cancel.is_set():
        raise RecognitionInterrupted()


def run_tool(
    command: list[str], label: str, *, env: Optional[dict[str, str]] = None, cancel: Optional[Event] = None
) -> str:
    check_interrupted(cancel)
    with subprocess.Popen(command, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          encoding="utf-8", errors="replace") as process:
        deadline = monotonic() + 120
        try:
            while True:
                check_interrupted(cancel)
                remaining = deadline - monotonic()
                if remaining <= 0:
                    raise RuntimeError(f"{label}: превышено время ожидания.")
                try:
                    stdout, stderr = process.communicate(timeout=min(remaining, 0.2) if cancel is not None else remaining)
                    break
                except subprocess.TimeoutExpired:
                    continue
        finally:
            if process.poll() is None:
                process.kill()
                process.communicate()
    check_interrupted(cancel)
    if process.returncode:
        details = stderr.strip() or f"код выхода {process.returncode}"
        raise RuntimeError(f"{label}: {details}")
    return stdout


def pdf_page_count(path: Path, cancel: Optional[Event] = None) -> int:
    pdfinfo = shutil.which("pdfinfo")
    if not pdfinfo:
        raise RuntimeError("Для сверки числа физических страниц нужен pdfinfo (Poppler).")
    try:
        output = run_tool([pdfinfo, str(path)], "pdfinfo", cancel=cancel)
    except RuntimeError:
        raise RuntimeError("Не удалось сверить число физических страниц PDF.") from None
    match = re.search(r"^Pages:\s+([1-9][0-9]*)\s*$", output, re.M)
    if not match:
        raise RuntimeError("Не удалось сверить число физических страниц PDF.")
    return int(match[1])


def recognize_images(
    directory: str, numbers: list[int], cancel: Optional[Event], *, geometry: bool = False,
) -> list[RecognizedPage]:
    powershell = shutil.which("powershell.exe")
    if not powershell:
        raise RuntimeError("Для локального распознавания нужен Windows PowerShell.")
    script = OCR_SCRIPT.read_text(encoding="utf-8")
    encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
    output = run_tool(
        [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        "Windows OCR",
        env={**os.environ, "KANTKOD_OCR_IMAGES": directory, "KANTKOD_OCR_GEOMETRY": str(int(geometry))},
        cancel=cancel,
    )
    recognized = TypeAdapter(list[RecognizedPage]).validate_json(output)
    if [page.number for page in recognized] != numbers:
        raise RuntimeError("OCR вернул страницы, которые не совпадают с запросом.")
    return recognized


def recognize_image(path: Path, format: str) -> list[str]:
    with TemporaryDirectory(prefix="kantkod-image-ocr-") as directory:
        shutil.copyfile(path, Path(directory) / f"page-00000001.{format}")
        return recognize_images(directory, [1], None)[0].lines


def pdf_digest(pdf: Path, cancel: Optional[Event] = None) -> str:
    source_hash = hashlib.sha256()
    with pdf.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            check_interrupted(cancel)
            source_hash.update(chunk)
    return source_hash.hexdigest()


def recognize_pdf(pdf: Path, page_numbers: list[int], cancel: Optional[Event] = None, *,
                  digest: Optional[str] = None) -> DocumentOcr:
    if pdf.suffix.lower() != ".pdf" or not pdf.is_file():
        raise ValueError(f"Файл PDF не найден: {pdf}")
    if not page_numbers or min(page_numbers) < 1:
        raise ValueError("Укажите номера физических страниц, начиная с 1.")

    poppler = shutil.which("pdftoppm")
    powershell = shutil.which("powershell.exe")
    if not poppler or not powershell:
        raise RuntimeError("Для OCR нужны pdftoppm (Poppler) и Windows PowerShell.")

    digest = digest or pdf_digest(pdf, cancel)

    requested = sorted(set(page_numbers))
    source_path = str(pdf.resolve())
    with TemporaryDirectory(prefix="kantkod-ocr-") as directory:
        workspace = Path(directory)
        for number in requested:
            prefix = workspace / f"page-{number:08d}"
            run_tool(
                [
                    poppler, "-f", str(number), "-l", str(number), "-scale-to", "2400",
                    "-png", "-singlefile", source_path, str(prefix),
                ],
                f"Рендер страницы {number}",
                cancel=cancel,
            )
            if not prefix.with_suffix(".png").is_file():
                raise ValueError(f"PDF не содержит страницу {number}.")

        recognized = recognize_images(directory, requested, cancel)

    pages = [page_from_lines(digest, page.number, page.lines) for page in recognized]
    return DocumentOcr(source=pdf.name, sha256=digest, pages=pages)


def page_from_lines(digest: str, page: int, lines: list[str]) -> Page:
    return Page(number=page, fragments=[
        Fragment(fragment_id=f"{digest[:16]}:p{page}:l{line}", line=line, text=text)
        for line, text in enumerate(lines, start=1) if text.strip()
    ])


def save_result(document: DocumentOcr) -> Path:
    stem = Path(document.source).stem
    output = ROOT / "local" / f"{stem}.{document.sha256[:12]}.ocr.json"
    write_atomic(output, document.model_dump_json(indent=2) + "\n")
    return output


def main() -> None:
    parser = argparse.ArgumentParser(description="Распознать выбранные физические страницы PDF.")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--pages", nargs="+", required=True, type=int)
    args = parser.parse_args()

    try:
        document = recognize_pdf(args.pdf, args.pages)
        output = save_result(document)
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(1, f"{error}\n")
    print(output)


if __name__ == "__main__":
    main()
