import argparse
import hashlib
import os
import re
from pathlib import Path

from pydantic import BaseModel, Field

from .library import library_path
from .local_io import write_atomic


APPENDIX_START = re.compile(r"^\s*приложение\b", re.I)


class LayoutHeading(BaseModel):
    page: int = Field(ge=1)
    text: str = Field(min_length=1, max_length=800)


class LayoutNotes(BaseModel):
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    headings: list[LayoutHeading]


def notes_file(digest: str) -> Path:
    return library_path().parent / "docling" / (digest + ".json")


def heading_from_docling(digest: str, page: int) -> str | None:
    try:
        notes = LayoutNotes.model_validate_json(notes_file(digest).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    if notes.sha256 != digest:
        return None
    matches = {item.text for item in notes.headings if item.page == page and APPENDIX_START.match(item.text)}
    return next(iter(matches)) if len(matches) == 1 else None


def pdf_digest(pdf: Path) -> str:
    digest = hashlib.sha256()
    with pdf.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def convert(pdf: Path, artifacts: Path, page_range: tuple[int, int] | None) -> LayoutNotes:
    from docling.datamodel.accelerator_options import AcceleratorDevice, AcceleratorOptions
    from docling.datamodel.base_models import ConversionStatus, InputFormat
    from docling.datamodel.pipeline_options import EasyOcrOptions, PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    before = pdf_digest(pdf)
    options = PdfPipelineOptions(
        artifacts_path=artifacts, enable_remote_services=False, do_table_structure=False,
        accelerator_options=AcceleratorOptions(device=AcceleratorDevice.CPU),
        ocr_options=EasyOcrOptions(lang=["ru", "en"], scale=1.5, download_enabled=False),
    )
    converter = DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=options)})
    result = converter.convert(pdf, page_range=page_range) if page_range else converter.convert(pdf)
    if result.status != ConversionStatus.SUCCESS:
        raise RuntimeError(f"Docling завершил разбор со статусом {result.status}.")
    doc = result.document
    headings = []
    for item, _ in doc.iterate_items():
        text = getattr(item, "text", "")
        if not APPENDIX_START.match(text) or len(item.prov) != 1:
            continue
        location = item.prov[0]
        if not (page := doc.pages.get(location.page_no)) or not page.size or not page.size.height:
            continue
        top = location.bbox.to_top_left_origin(page.size.height).t
        if 0 <= top <= page.size.height * 0.30:
            headings.append(LayoutHeading(page=location.page_no, text=" ".join(text.split())[:800]))
    if pdf_digest(pdf) != before:
        raise RuntimeError("PDF изменился во время разбора.")
    return LayoutNotes(sha256=before, headings=headings)


def main() -> None:
    parser = argparse.ArgumentParser(description="Сохранить подсказки Docling для ручной сверки PDF.")
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--artifacts", type=Path, required=True)
    parser.add_argument("--pages", nargs=2, type=int, metavar=("FIRST", "LAST"))
    args = parser.parse_args()
    if not args.pdf.is_file() or args.pdf.suffix.lower() != ".pdf" or (args.pages and not 1 <= args.pages[0] <= args.pages[1]):
        parser.error("Укажите локальный PDF и диапазон физических страниц.")
    if not args.artifacts.is_dir():
        parser.error("Сначала подготовьте локальный каталог моделей Docling и EasyOCR.")
    os.environ["HF_HUB_OFFLINE"] = "1"
    try:
        page_range = tuple(args.pages) if args.pages else None
        notes = convert(args.pdf.resolve(), args.artifacts.resolve(), page_range)
        output = notes_file(notes.sha256)
        write_atomic(output, notes.model_dump_json(indent=2) + "\n")
    except (ImportError, OSError, RuntimeError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"Кандидаты Docling на страницах {', '.join(str(item.page) for item in notes.headings) or '—'}.")
    print(output)


if __name__ == "__main__":
    main()
