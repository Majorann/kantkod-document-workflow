import argparse
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase.pdfmetrics import registerFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

from .prepare_completeness import default_font, prepare


ORDER = "Приказ Управления учебных обращений от 5 марта 2027 г. № 482"
OLD_ORDER = "Приказ Управления учебных обращений от 5 марта 2026 г. № 482"
INSTRUCTION = "Инструкция Управления учебных обращений от 8 марта 2027 г. № 19"
PRIMARY = "Отдел готовит ответ на первичное обращение в течение {} календарных дней со дня регистрации обращения."
REPEAT = "Отдел готовит ответ на повторное обращение в течение 21 календарного дня со дня регистрации обращения."
TYPOS = ("подготавлвает", "соглосование", "провереяет", "утвержддает")
EXACT = ((ORDER, "1. " + PRIMARY.format(12)), ("Повторные обращения", "2. " + REPEAT))
HISTORICAL = ((OLD_ORDER, "1. " + PRIMARY.format(28)),)
GUIDE = ((INSTRUCTION, "7. " + PRIMARY.format(16)),)
NAMES = "Секретарь Яровелова передаёт отчёт в МКУ «Бюро Северолесья»."


def write_pdf(path, pages):
    pdf = Canvas(str(path), pagesize=A4, invariant=True, pageCompression=True)
    pdf.setTitle(path.stem)
    for page, lines in enumerate(pages, 1):
        pdf.setFillColor(HexColor("#154F56"))
        pdf.setFont("ScenarioFixture", 12)
        pdf.drawString(48, 786, "СИНТЕТИЧЕСКИЙ ПРИМЕР")
        pdf.drawRightString(547, 786, f"{page} / {len(pages)}")
        pdf.line(48, 772, 547, 772)
        pdf.setFillColor(HexColor("#18212B"))
        y = 735
        for line in lines:
            for segment in simpleSplit(line, "ScenarioFixture", 13, 499):
                pdf.setFont("ScenarioFixture", 13)
                pdf.drawString(48, y, segment)
                y -= 18
            y -= 12
        pdf.showPage()
    pdf.save()


def make_group(root, name, documents, guide):
    group = root / name
    group.mkdir()
    for title, pages in documents.items():
        write_pdf(group / f"{title}.pdf", pages)
    (group / "ОРИЕНТИРЫ.txt").write_text(guide + "\n", encoding="utf-8")
    return group


def generate(root, font):
    root.mkdir(parents=True, exist_ok=False)
    registerFont(TTFont("ScenarioFixture", str(font)))
    shared = {"Приказ 2027": EXACT, "Приказ 2026": HISTORICAL, "Инструкция": GUIDE}
    make_group(root, "01 Поиск по документу", shared,
               "Запрос по приказу № 482 от 5 марта 2027 г. о первичном обращении: 12 календарных дней, стр. 1. "
               "Повторное обращение: 21 календарный день, стр. 2. Приказ 2026 года: 28 дней, стр. 1. "
               "При упоминании только инструкции область поиска ограничена её файлом: 16 дней, стр. 1.")
    make_group(root, "02 Краткая сводка", {
        **shared, "Ответственные": (("Распределение обязанностей",
                                   "Ответственный за контроль — начальник учебного отдела.",
                                   "Секретарь обязан представить отчёт до 20 июня 2027 года."),),
    }, "Запрос: «Выдели сроки и ответственных». Эталон — 12, 21, 28 и 16 календарных дней с привязкой к "
       "конкретным документам, дата отчёта 20 июня 2027, отдел, начальник и секретарь.")
    make_group(root, "03 Консультация", shared,
               "Вопрос: «Какие сроки ответа на первичное обращение и что нужно сверить?». "
               "Ожидаемые факты: 12 дней по приказу 2027 года, 28 по приказу 2026 года, 16 по инструкции. "
               "Юридический приоритет и актуальность из материалов не следуют.")
    package = make_group(root, "04 Проверка комплектности", {
        "Ссылка на отдельную форму": (("Постановление от 5 марта 2027 г. № 483",
                                      "Форма приведена в приложении № 1 к постановлению."),),
        "Отдельная форма": (("Приложение № 1 к постановлению № 483", "Учебная форма учёта обращений."),),
        "Два заголовка": (("Постановление от 5 марта 2027 г. № 484",
                          "Форма приведена в приложении № 1 к постановлению."),
                         ("Приложение № 1 к постановлению № 484", "Форма А."),
                         ("Приложение № 1 к постановлению № 484", "Форма Б.")),
    }, "Отдельная форма становится кандидатом только при её включении в комплект. "
       "В файле с двумя заголовками № 1 нужна ручная сверка. Подпапка «Размеченные примеры» "
       "содержит синтетические PDF, OCR и mock-предложения для трёх контрольных исходов.")
    prepare(package / "Размеченные примеры", font)
    impact = make_group(root, "05 Влияние изменения срока", {},
                        "Для каждого примера выберите три файла одной подпапки и назначьте роли по именам.")
    for folder, new, instruction, header, expected in (
        ("А Устаревший срок", 12, 16, ORDER, "Инструкция потенциально устарела, 16 → 12, в инструкции 16."),
        ("Б Согласовано", 12, 12, ORDER, "Сроки согласованы, 16 → 12, в инструкции 12."),
        ("В Без изменения", 16, 16, ORDER, "Срок не изменился, во всех трёх документах 16 дней."),
        ("Г Другой акт", 12, 16, OLD_ORDER, "Ручная сверка. Реквизиты редакций различаются по году."),
    ):
        make_group(impact, folder, {
            "1 Старая редакция": ((ORDER, "3. " + PRIMARY.format(16)),),
            "2 Новая редакция": ((header, "9. " + PRIMARY.format(new)),),
            "3 Инструкция": ((INSTRUCTION, "7. " + PRIMARY.format(instruction)),),
        }, expected)
    make_group(root, "06 Орфография", {
        "Текст с опечатками": (("Отдел подготавлвает проект и направляет его на соглосование.",),
                               ("Секретарь провереяет реквизиты. Начальник утвержддает проект.",)),
        "Контрольный текст": (("Отдел подготавливает проект и направляет его на согласование.",),
                              ("Секретарь проверяет реквизиты. Начальник утверждает проект.",)),
        "Имена и аббревиатуры": ((NAMES,),),
    }, "В первом файле четыре намеренные опечатки, по две на странице. "
       "Во втором и третьем файлах намеренных ошибок нет.")
    make_group(root, "07 Полная ИИ проверка", {
        "Противоречие срока": ((ORDER, "1. " + PRIMARY.format(12)),
                               ("Дополнительные условия",
                                "8. " + PRIMARY.format(21).replace("календарных дней", "календарного дня"),
                                "Форма приведена в приложении № 3 к приказу.")),
        "Неполные сведения": ((ORDER, "Подготовить ответ на обращение.",
                              "Срок и ответственного определят после согласования."), ()),
    }, "В первом PDF сроки одной обязанности расходятся: 12 и 21 день, стр. 1–2. "
       "Заголовка приложения № 3 в PDF нет. Во втором PDF срок и исполнитель не определены, "
       "а на странице 2 нет содержательного текста.")


def main():
    parser = argparse.ArgumentParser(description="Собрать учебные PDF для семи сценариев.")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--font", type=Path, default=default_font())
    args = parser.parse_args()
    if not args.font or not args.font.is_file():
        parser.error("Укажите --font с кириллическим TTF-шрифтом.")
    generate(args.output, args.font)


if __name__ == "__main__":
    main()
