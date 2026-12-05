"""Read bounded Office Open XML packages without opening links or executing content."""

import posixpath
import re
from dataclasses import dataclass
from pathlib import Path
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from defusedxml.ElementTree import iterparse
from defusedxml.common import DefusedXmlException

from .models import CellValue, DocxLocation, XlsxLocation

MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_EXPANDED_BYTES = 64 * 1024 * 1024
MAX_PART_BYTES = 12 * 1024 * 1024
MAX_MEMBERS = 2048
MAX_NODES = 160_000
MAX_PASSAGES = 12_000
MAX_TEXT = 2_000_000

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
P = "{http://schemas.openxmlformats.org/package/2006/relationships}"
CELL = re.compile(r"([A-Z]{1,3})([1-9][0-9]{0,6})\Z")


class OfficeError(ValueError):
    pass


@dataclass(frozen=True)
class OfficePassage:
    quote: str
    location: DocxLocation | XlsxLocation
    cell_value: CellValue | None = None


class Package:
    def __init__(self, archive: ZipFile):
        members = archive.infolist()
        self.archive = archive
        self.names = {member.filename for member in members}
        self.nodes = 0
        self.text = 0
        if (
            len(members) > MAX_MEMBERS or len(members) != len(self.names)
            or sum(member.file_size for member in members) > MAX_EXPANDED_BYTES
            or any(member.file_size > MAX_PART_BYTES or member.flag_bits & 1 for member in members)
        ):
            raise OfficeError("Превышен лимит распаковки Office или архив зашифрован.")

    def xml(self, name):
        try:
            with self.archive.open(name) as part:
                parsed = iterparse(part, events=("start",), forbid_dtd=True)
                root = None
                for _, element in parsed:
                    if root is None:
                        root = element
                    self.nodes += 1
                    if self.nodes > MAX_NODES:
                        raise OfficeError("Превышен лимит элементов Office.")
                if root is None:
                    raise OfficeError("В документе Office пустая XML-часть.")
                return root
        except (KeyError, ParseError, DefusedXmlException, RuntimeError, BadZipFile, NotImplementedError):
            raise OfficeError("Документ Office повреждён или использует неподдерживаемые XML-данные.") from None

    def relationships(self, name):
        directory, filename = posixpath.split(name)
        rel_path = posixpath.join(directory, "_rels", filename + ".rels")
        if rel_path not in self.names:
            return {}
        targets = {}
        for element in self.xml(rel_path).findall(P + "Relationship"):
            target = element.get("Target", "")
            if (element.get("TargetMode", "").casefold() == "external" or not target
                    or any(symbol in target for symbol in (":", "\\", "?", "#")) or target.startswith("//")):
                continue
            resolved = posixpath.normpath(target[1:] if target.startswith("/") else posixpath.join(directory, target))
            if resolved in self.names:
                targets[element.get("Id")] = (resolved, element.get("Type", "").rsplit("/", 1)[-1])
        return targets

    def collect(self, passages):
        output = []
        for passage in passages:
            self.text += len(passage.quote) + (len(passage.cell_value.formula or "") if passage.cell_value else 0)
            if len(output) >= MAX_PASSAGES or self.text > MAX_TEXT:
                raise OfficeError("Превышен лимит текста или фрагментов Office.")
            output.append(passage)
        return output


def word_text(paragraph):
    pieces = []
    for element in paragraph.iter():
        if element.tag == W + "t" and element.text:
            pieces.append(element.text)
        elif element.tag == W + "tab":
            pieces.append("\t")
        elif element.tag in (W + "br", W + "cr"):
            pieces.append("\n")
    return "".join(pieces)


def heading_styles(package):
    if "word/styles.xml" not in package.names:
        return set()
    styles = package.xml("word/styles.xml")
    headings = set()
    parents = {}
    for style in styles.findall(W + "style"):
        ident = style.get(W + "styleId")
        if not ident or style.get(W + "type") != "paragraph":
            continue
        name = style.find(W + "name")
        label = name.get(W + "val", "").casefold() if name is not None else ""
        if label.startswith(("heading", "title", "заголовок")) or style.find(f"{W}pPr/{W}outlineLvl") is not None:
            headings.add(ident)
        parent = style.find(W + "basedOn")
        if parent is not None:
            parents[ident] = parent.get(W + "val")
    for ident in parents:
        parent = parents[ident]
        for _ in range(24):
            if parent in headings:
                headings.add(ident)
                break
            if parent not in parents:
                break
            parent = parents[parent]
    return headings


def word_passages(body, headings):
    section = 1

    def blocks(parent, path=(), cell=None):
        nonlocal section
        if len(path) > 30:
            raise OfficeError("Превышена глубина вложенности Word.")
        for index, block in enumerate(parent, 1):
            location = (*path, index)
            if block.tag == W + "p":
                value = word_text(block)
                style = block.find(f"{W}pPr/{W}pStyle")
                style_id = style.get(W + "val", "") if style is not None else ""
                heading = (
                    style_id in headings or style_id.casefold().startswith(("heading", "title"))
                    or block.find(f"{W}pPr/{W}outlineLvl") is not None
                )
                if value.strip():
                    yield OfficePassage(value, DocxLocation(
                        section=section, block_path=list(location),
                        element="table_cell" if cell else ("heading" if heading else "paragraph"),
                        row=cell[0] if cell else None, column=cell[1] if cell else None,
                    ))
                if not cell and block.find(f"{W}pPr/{W}sectPr") is not None:
                    section += 1
            elif block.tag == W + "tbl":
                for row_index, row in enumerate(block.findall(W + "tr"), 1):
                    column = 1
                    for column_index, column_node in enumerate(row.findall(W + "tc"), 1):
                        yield from blocks(column_node, (*location, row_index, column_index), (row_index, column))
                        span = column_node.find(f"{W}tcPr/{W}gridSpan")
                        column += max(1, int(span.get(W + "val", "1"))) if span is not None else 1
            elif block.tag == W + "sdt":
                content = block.find(W + "sdtContent")
                if content is not None:
                    yield from blocks(content, location, cell)

    yield from blocks(body)


def cell_coordinates(address):
    match = CELL.fullmatch(address)
    if not match:
        raise OfficeError("В Excel обнаружен недопустимый адрес ячейки.")
    column = 0
    for letter in match[1]:
        column = column * 26 + ord(letter) - ord("A") + 1
    row = int(match[2])
    if column > 16384 or row > 1048576:
        raise OfficeError("В Excel обнаружен недопустимый адрес ячейки.")
    return row, column


def sheet_tables(package, sheet, path):
    targets = package.relationships(path)
    tables = []
    for item in sheet.findall(f"{S}tableParts/{S}tablePart"):
        target = targets.get(item.get(R + "id"))
        if target is None or target[1] != "table":
            continue
        table = package.xml(target[0])
        start, _, end = table.get("ref", "").partition(":")
        top, left = cell_coordinates(start)
        bottom, right = cell_coordinates(end or start)
        tables.append((top, left, bottom, right, table.get("displayName") or table.get("name")))
        if len(tables) > 128:
            raise OfficeError("Превышен лимит таблиц на листе Excel.")
    return tables



def rich_text(node):
    if node is None:
        return ""
    return "".join(
        (child.text or "") if child.tag == S + "t" else (child.findtext(S + "t") or "")
        for child in node if child.tag in (S + "t", S + "r")
    )


def column_name(column):
    label = ""
    while column:
        column, digit = divmod(column - 1, 26)
        label = chr(ord("A") + digit) + label
    return label


def worksheet_cells(sheet):
    active_row = 0
    for row in sheet.findall(f"{S}sheetData/{S}row"):
        row_value = row.get("r")
        active_row = int(row_value) if row_value is not None else active_row + 1
        column = 0
        for cell in row.findall(S + "c"):
            address = cell.get("r") or (column_name(column + 1) + str(active_row))
            active_row, column = cell_coordinates(address)
            yield cell, address, active_row, column


def sheet_value(cell, shared):
    cell_type = cell.get("t", "n")
    raw_value = cell.findtext(S + "v")
    formula = cell.find(S + "f")
    if cell_type == "s" and raw_value is not None:
        index = int(raw_value)
        if not 0 <= index < len(shared):
            raise OfficeError("В Excel некорректная ссылка на строку.")
        raw_value = shared[index]
    elif cell_type == "inlineStr":
        raw_value = rich_text(cell.find(S + "is"))
    value = CellValue(value_type=cell_type, value=raw_value)
    if formula is not None:
        value.value = None
        value.formula = ("=" + formula.text) if formula.text else None
        value.cached_value = raw_value
        # A shared formula can omit its expression in the cell. Keep its saved result as-is.
        if value.formula is None:
            value.value_type = "formula:" + formula.get("t", "unknown") + ":" + cell_type
    return value


def sheet_passages(package, workbook):
    targets = package.relationships("xl/workbook.xml")
    shared_path = next((path for path, kind in targets.values() if kind == "sharedStrings"), None)
    if shared_path is None and "xl/sharedStrings.xml" in package.names:
        shared_path = "xl/sharedStrings.xml"
    shared = [
        rich_text(item)
        for item in package.xml(shared_path).findall(S + "si")
    ] if shared_path else []
    for item in workbook.findall(f"{S}sheets/{S}sheet"):
        target = targets.get(item.get(R + "id"))
        sheet_name = item.get("name", "")
        if target is None or target[1] not in ("worksheet", "chartsheet") or not sheet_name:
            raise OfficeError("В Excel недоступна часть одного из листов.")
        if target[1] == "chartsheet":
            continue
        path = target[0]
        sheet = package.xml(path)
        tables = sheet_tables(package, sheet, path)
        seen = set()
        for cell, address, row, column in worksheet_cells(sheet):
            if address in seen:
                raise OfficeError("В листе Excel повторяется адрес ячейки.")
            seen.add(address)
            value = sheet_value(cell, shared)
            quote = value.value if value.formula is None and value.cached_value is None else value.cached_value
            if quote is None:
                quote = value.formula
            if quote is None or not quote.strip():
                continue
            table = next((name for t, l, b, r, name in tables if t <= row <= b and l <= column <= r), None)
            yield OfficePassage(quote, XlsxLocation(sheet=sheet_name, cell=address, table=table), value)


def read_office(path: Path, format: str, *, strict_word=False) -> list[OfficePassage]:
    try:
        if path.stat().st_size > MAX_FILE_BYTES:
            raise OfficeError("Размер документа Office превышает 20 МБ.")
        with ZipFile(path) as archive:
            package = Package(archive)
            if format == "docx":
                body = package.xml("word/document.xml").find(W + "body")
                if body is None:
                    raise OfficeError("В Word отсутствует основная часть документа.")
                if strict_word:
                    check_word_deadline_coverage(body)
                return package.collect(word_passages(body, heading_styles(package)))
            workbook = package.xml("xl/workbook.xml")
            if workbook.tag != S + "workbook":
                raise OfficeError("В Excel отсутствует книга.")
            return package.collect(sheet_passages(package, workbook))
    except OfficeError:
        raise
    except (OSError, ValueError, BadZipFile, OverflowError):
        raise OfficeError("Не удалось прочитать документ Office.") from None


def check_word_deadline_coverage(body):
    tags = {node.tag for node in body.iter()}
    unsupported = (
        (("ins", "del", "moveFrom", "moveTo", "pPrChange", "rPrChange"), "непринятые исправления"),
        (("drawing", "pict", "object", "txbxContent", "altChunk", "subDoc"), "рисунки, текстовые поля или вложенные объекты"),
        (("footnoteReference", "endnoteReference"), "сноски"),
        (("vanish", "webHidden"), "скрытый текст"),
    )
    for names, reason in unsupported:
        if not tags.isdisjoint(W + name for name in names):
            raise OfficeError(f"В Word обнаружены {reason}. Нужна ручная сверка полного текста.")
