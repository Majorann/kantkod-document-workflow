import argparse
import hashlib
import os
from io import BytesIO
from pathlib import Path
from typing import Optional

from pydantic import TypeAdapter

from backend.checks.completeness import ACT, Mark, ReviewPacket
from backend.core.library import LibraryEntry
from backend.core.local_io import write_atomic
from backend.core.ocr import DocumentOcr, Fragment, Page


ACT_NUMBER = "101"
SECTION = "регистрации заявок"
LABEL = "СИНТЕТИЧЕСКИЙ ПРИМЕР"
PAGES = (
    (
        f"Учебное постановление № {ACT_NUMBER}",
        "Перечень материалов приведён в приложении № 1 к постановлению.",
        "График приведён в приложении № 2 к постановлению.",
    ),
    (
        f"Приложение № 1 к постановлению № {ACT_NUMBER}",
        f"Порядок {SECTION}",
        "Форма приведена в приложении № 1 к настоящему порядку.",
    ),
    (
        f"Приложение № 1 к порядку {SECTION}",
        "Учебная форма регистрации заявки.",
    ),
    (
        f"Приложение № 2 к постановлению № {ACT_NUMBER}",
        "Учебный график приёма заявок.",
    ),
)


def default_font() -> Optional[Path]:
    candidates = [
        Path(os.getenv("WINDIR", "C:/Windows")) / "Fonts" / "arial.ttf",
        Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        Path("/System/Library/Fonts/Supplemental/Arial.ttf"),
    ]
    return next((candidate for candidate in candidates if candidate.is_file()), None)


def pdf_bytes(font: Path, page_count: int, subtitle: str) -> bytes:
    from reportlab.lib.colors import HexColor
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfbase.pdfmetrics import registerFont
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen.canvas import Canvas

    registerFont(TTFont("KantkodDemo", str(font)))
    output = BytesIO()
    pdf = Canvas(output, pagesize=A4, invariant=True, pageCompression=True)
    pdf.setTitle(LABEL)
    width, height = A4
    for page_number, lines in enumerate(PAGES[:page_count], start=1):
        pdf.setFillColor(HexColor("#154F56"))
        pdf.rect(0, height - 108, width, 108, fill=True, stroke=False)
        pdf.setFillColor(HexColor("#FFFFFF"))
        pdf.setFont("KantkodDemo", 16)
        pdf.drawString(46, height - 49, LABEL)
        pdf.setFont("KantkodDemo", 11)
        pdf.drawString(46, height - 80, subtitle)
        pdf.drawRightString(width - 46, height - 49, f"{page_number} / {page_count}")
        pdf.setFillColor(HexColor("#18212B"))
        pdf.setFont("KantkodDemo", 16)
        pdf.drawString(46, height - 160, lines[0])
        pdf.setFont("KantkodDemo", 12)
        for offset, line in enumerate(lines[1:]):
            pdf.drawString(46, height - 202 - 25 * offset, line)
        pdf.showPage()
    pdf.save()
    return output.getvalue()


def synthetic_ocr(filename: str, pdf: bytes, included_pages: list[int]) -> DocumentOcr:
    digest = hashlib.sha256(pdf).hexdigest()
    return DocumentOcr(
        source=filename,
        sha256=digest,
        engine="synthetic-demo",
        pages=[
            Page(
                number=page,
                fragments=[
                    Fragment(fragment_id=f"{digest[:16]}:p{page}:l{line}", line=line, text=text)
                    for line, text in enumerate(PAGES[page - 1], start=1)
                ],
            )
            for page in included_pages
        ],
    )


def synthetic_marks(ocr: DocumentOcr, *, missing_copy: bool, incomplete_ocr: bool) -> ReviewPacket:
    fragments = {
        (page.number, fragment.line): fragment.fragment_id
        for page in ocr.pages
        for fragment in page.fragments
    }
    main_section_id = fragments[2, 1]
    references = [
        Mark(fragment_ids=[fragments[1, 2]], parent_id=ACT),
        Mark(fragment_ids=[fragments[1, 3]], parent_id=ACT),
        Mark(fragment_ids=[fragments[2, 3]], parent_id=main_section_id),
    ]
    headings = [Mark(
        fragment_ids=[main_section_id, fragments[2, 2]],
        parent_id=ACT,
        section_marker=SECTION,
    )]
    matches = [{"reference_id": fragments[1, 2], "appendix_id": main_section_id}]
    if not incomplete_ocr:
        headings.append(Mark(fragment_ids=[fragments[3, 1]], parent_id=main_section_id))
        matches.append({"reference_id": fragments[2, 3], "appendix_id": fragments[3, 1]})
    if not missing_copy:
        headings.append(Mark(fragment_ids=[fragments[4, 1]], parent_id=ACT))
        matches.append({"reference_id": fragments[1, 3], "appendix_id": fragments[4, 1]})
    return ReviewPacket(
        sha256=ocr.sha256,
        reviewed_pages=[page.number for page in ocr.pages],
        heading_inventory_complete=not incomplete_ocr,
        references=references,
        headings=headings,
        proposal={"matches": matches, "unmatched_reference_ids": [fragments[1, 3]] if missing_copy else []},
    )


def prepare(directory: Path, font: Path) -> Path:
    complete_name = "demo-complete.pdf"
    missing_name = "demo-missing.pdf"
    complete_pdf = pdf_bytes(font, 4, "Учебный комплект")
    missing_pdf = pdf_bytes(font, 3, "Тестовая копия. Приложение № 2 к постановлению исключено.")
    variants = [
        LibraryEntry(id="demo-complete", title="Синтетика. Полный комплект", number=ACT_NUMBER, pdf=complete_name),
        LibraryEntry(id="demo-missing", title="Синтетика. Тестовая копия без приложения № 2", number=ACT_NUMBER, pdf=missing_name),
        LibraryEntry(id="demo-review", title="Синтетика. Частичный OCR", number=ACT_NUMBER, pdf=complete_name),
    ]
    directory.mkdir(parents=True, exist_ok=False)
    (directory / complete_name).write_bytes(complete_pdf)
    (directory / missing_name).write_bytes(missing_pdf)
    for entry, pdf, pages in zip(
        variants,
        (complete_pdf, missing_pdf, complete_pdf),
        ([1, 2, 3, 4], [1, 2, 3], [1, 2, 4]),
    ):
        entry.ocr = Path(f"{entry.id}.ocr.json")
        entry.appendix_check = Path(f"{entry.id}.checks.json")
        ocr = synthetic_ocr(entry.pdf.name, pdf, pages)
        marks = synthetic_marks(ocr, missing_copy=entry.id == "demo-missing", incomplete_ocr=entry.id == "demo-review")
        write_atomic(directory / entry.ocr, ocr.model_dump_json(indent=2) + "\n")
        write_atomic(directory / entry.appendix_check, marks.model_dump_json(indent=2, exclude_none=True) + "\n")
    # Publish the manifest once its inputs are ready.
    manifest = directory / "library.json"
    entries = TypeAdapter(list[LibraryEntry]).dump_json(variants, indent=2, exclude_none=True)
    write_atomic(manifest, entries.decode("utf-8") + "\n")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Собрать локальную синтетическую библиотеку для проверки комплектности.")
    parser.add_argument("--output", type=Path, default=Path("local/completeness-synthetic"), help="Новый каталог библиотеки.")
    parser.add_argument("--font", type=Path, default=default_font(), help="Файл TTF со знаками кириллицы и №.")
    args = parser.parse_args()
    if args.font is None or not args.font.is_file():
        parser.error("Укажите файл TTF через --font.")
    try:
        manifest = prepare(args.output, args.font)
    except ModuleNotFoundError as error:
        if error.name != "reportlab":
            raise
        parser.error("Для генерации PDF установите ReportLab в окружение демо.")
    except FileExistsError:
        parser.error(f"Каталог {args.output} уже существует. Выберите новый путь через --output.")
    except OSError as error:
        parser.error(str(error))
    print(manifest.resolve())


if __name__ == "__main__":
    main()
