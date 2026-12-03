import argparse
import base64
import hashlib
import os
import shutil
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Optional

from pydantic import BaseModel, TypeAdapter

from .local_io import write_atomic


ROOT = Path(__file__).resolve().parents[2]
OCR_SCRIPT = Path(__file__).with_name("windows_ocr.ps1")


class RecognizedPage(BaseModel):
    number: int
    lines: list[str]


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


def run_tool(
    command: list[str], label: str, *, env: Optional[dict[str, str]] = None
) -> str:
    try:
        result = subprocess.run(
            command, env=env, capture_output=True, encoding="utf-8", errors="replace", timeout=120
        )
    except subprocess.TimeoutExpired as error:
        raise RuntimeError(f"{label}: превышено время ожидания.") from error
    if result.returncode:
        details = result.stderr.strip() or f"код выхода {result.returncode}"
        raise RuntimeError(f"{label}: {details}")
    return result.stdout


def recognize_pdf(pdf: Path, page_numbers: list[int]) -> DocumentOcr:
    if pdf.suffix.lower() != ".pdf" or not pdf.is_file():
        raise ValueError(f"Файл PDF не найден: {pdf}")
    if not page_numbers or min(page_numbers) < 1:
        raise ValueError("Укажите номера физических страниц, начиная с 1.")

    poppler = shutil.which("pdftoppm")
    powershell = shutil.which("powershell.exe")
    if not poppler or not powershell:
        raise RuntimeError("Для OCR нужны pdftoppm (Poppler) и Windows PowerShell.")

    source_hash = hashlib.sha256()
    with pdf.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            source_hash.update(chunk)
    digest = source_hash.hexdigest()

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
            )
            if not prefix.with_suffix(".png").is_file():
                raise ValueError(f"PDF не содержит страницу {number}.")

        script = OCR_SCRIPT.read_text(encoding="utf-8")
        encoded = base64.b64encode(script.encode("utf-16-le")).decode("ascii")
        output = run_tool(
            [powershell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
            "Windows OCR",
            env={**os.environ, "KANTKOD_OCR_IMAGES": directory},
        )

    recognized = TypeAdapter(list[RecognizedPage]).validate_json(output)
    if [page.number for page in recognized] != requested:
        raise RuntimeError("OCR вернул страницы, которые не совпадают с запросом.")

    pages = [
        Page(
            number=page.number,
            fragments=[
                Fragment(
                    fragment_id=f"{digest[:16]}:p{page.number}:l{line}",
                    line=line,
                    text=text,
                )
                for line, text in enumerate(page.lines, start=1)
                if text.strip()
            ],
        )
        for page in recognized
    ]
    return DocumentOcr(source=pdf.name, sha256=digest, pages=pages)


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
