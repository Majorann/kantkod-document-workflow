# КАНТКОД · Проверка закупочных заявок

Локальный каркас третьего трека. FastAPI запускает демонстрационный анализ синтетического комплекта. React показывает состояние запуска, затем одну строку с причиной и доказательствами.

## Запуск

Нужны Python 3.9+ и Node.js 22.12+ с npm. В PowerShell из корня репозитория запустите API.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Во втором терминале из корня запустите фронт.

```powershell
cd frontend
npm ci
npm run dev
```

Откройте [экран](http://127.0.0.1:5173/) и нажмите «Запустить анализ». Экран покажет отметку MOCK и строку «Нужна ручная сверка». [OpenAPI](http://127.0.0.1:8000/docs) содержит три операции анализа.

## Данные и работа команды

- [Описание полученных файлов и реальный пример](docs/data.md)
- [Контракт API](docs/contract.md) и [общий JSON-пример](fixtures/result.mock.json)
- Промпты для веток [ядра](tasks/01-core.md), [фронта](tasks/02-frontend.md), [проверок](tasks/03-checks.md) и [демо](tasks/04-demo.md)
- [Общие правила для агентов](AGENTS.md)

## DeepSeek

[Адаптер](backend/deepseek.py) по умолчанию выдаёт mock-кандидаты. HTTP-ручки каркаса воспроизводят общий JSON-пример. Они не вызывают адаптер и не загружают PDF.

После согласования условий API и передачи данных задайте переменные процесса по [.env.example](.env.example). Для сетевого вызова адаптер требует `DEEPSEEK_MODE=live`, `DEEPSEEK_DATA_TRANSFER_APPROVED=true`, ключ в `DEEPSEEK_API_KEY` и явный список разрешённых ID для конкретной порции фрагментов. Ответ содержит предложения модели. Код ядра должен сверять ссылки и значения перед сравнением. [Условия DeepSeek API](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)
