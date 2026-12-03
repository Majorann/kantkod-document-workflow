# КАНТКОД · Внутренний документооборот

Локальный каркас третьего трека для работы с документами правительства региона. FastAPI и React запускаются без подключённого сценария анализа.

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

Откройте [экран](http://127.0.0.1:5173/). [OpenAPI](http://127.0.0.1:8000/docs) содержит три операции анализа. Чтобы вручную проверить обмен по контракту, скопируйте [пустой пример ответа](fixtures/result.mock.json) в игнорируемый `local/result.mock.json` перед запуском API.

## Данные и работа команды

- [Описание корпуса](docs/data.md)
- [Контракт API](docs/contract.md)
- [Общие правила для агентов](AGENTS.md)

## DeepSeek

[Адаптер](backend/deepseek.py) по умолчанию возвращает пустой ответ с отметкой mock. Для сценария нужно передать инструкцию и выбранные фрагменты. HTTP-ручки работают с локальной тестовой фикстурой.

После согласования условий API и передачи данных задайте переменные процесса по [.env.example](.env.example). Для сетевого вызова адаптер требует `DEEPSEEK_MODE=live`, `DEEPSEEK_DATA_TRANSFER_APPROVED=true`, ключ в `DEEPSEEK_API_KEY` и явный список разрешённых ID для конкретной порции фрагментов. Код сценария должен сверять ссылки и факты из ответа модели с источниками. [Условия DeepSeek API](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)
