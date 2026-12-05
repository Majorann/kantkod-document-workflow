import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pypdfium2 as pdfium

from ..core.library import Document, LibraryEntry
from .package_spelling import check_package_spelling, native_lines, spelling_candidates


class PackageSpellingTest(unittest.TestCase):
    def test_only_visible_pdf_text_reaches_the_checker(self):
        raw = pdfium.raw
        data = BytesIO()
        with closing(pdfium.PdfDocument.new()) as pdf, closing(pdf.new_page(200, 200)) as page:
            for mode, value, y in (
                (raw.FPDF_TEXTRENDERMODE_FILL, "Original text", 150),
                (raw.FPDF_TEXTRENDERMODE_INVISIBLE, "Recognized text", 100),
            ):
                obj = pdfium.PdfTextObj(raw.FPDFPageObj_NewTextObj(pdf, b"Helvetica", 12), pdf=pdf)
                try:
                    encoded = (raw.FPDF_WCHAR * (len(value) + 1))(*(ord(char) for char in value))
                    self.assertTrue(raw.FPDFText_SetText(obj, encoded))
                    self.assertTrue(raw.FPDFTextObj_SetTextRenderMode(obj, mode))
                    raw.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 25, y)
                    page.insert_obj(obj)
                finally:
                    obj.close()
            page.gen_content()
            pdf.save(data)

        with closing(pdfium.PdfDocument(data.getvalue())) as pdf, closing(pdf[0]) as page:
            lines, hidden, _, _ = native_lines(page, raw)
        self.assertEqual(lines, ["Original text"])
        self.assertTrue(hidden)

    def test_codes_dates_abbreviations_and_damaged_tokens_are_excluded(self):
        line = "докумнет № дакумент, 12 дакумент, ДАКУМЕНТ, 17-дакумент, даку́мент, дакумент.рф, дaкумент."
        self.assertEqual([word[0] for word in spelling_candidates(line)], ["докумнет"])

    def test_dictionary_finds_typos_and_accepts_declined_forms(self):
        lines = [
            "Отдел подготавлвает ответ и передаёт его на соглосование.",
            "Секретарь провереяет реквизиты обращения.",
            "Руководитель утвержддает результат проверки.",
        ]
        with TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.pdf"
            with closing(pdfium.PdfDocument.new()) as pdf, closing(pdf.new_page(200, 200)):
                pdf.save(path)
            entry = LibraryEntry(id="synthetic", title="Учебный текст", pdf=path)
            with patch("backend.checks.package_spelling.native_lines", return_value=(lines, False, False, False)):
                findings = check_package_spelling([Document(entry, path, None)]).documents[0].findings

        self.assertEqual({row.original: row.suggestion for row in findings}, {
            "подготавлвает": "подготавливает",
            "соглосование": "согласование",
            "провереяет": "проверяет",
            "утвержддает": "утверждает",
        })
