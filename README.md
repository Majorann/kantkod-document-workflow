# КАНТКОД · Внутренний документооборот

Локальный каркас третьего трека для работы с документами правительства региона. Экран «Спросить по документам» ищет по локальной библиотеке, показывает подтверждённые выдержки и открывает страницу PDF.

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

Добавьте документы в [локальную библиотеку](docs/core/search.md). Откройте [экран](http://127.0.0.1:5173/) и задайте вопрос. Ручки библиотеки и исходного анализа доступны в [OpenAPI](http://127.0.0.1:8000/docs).

## Данные и работа команды

- [Функции и ограничения MVP](docs/mvp-status.md)
- [Описание корпуса](docs/data.md)
- [Контракт API](docs/contract.md)
- [Проверка комплектности №655 и сценарии тестирования](docs/demo/completeness.md)
- [Синтетическое демо комплектности](docs/demo/synthetic-completeness.md)
- [Общие правила для агентов](AGENTS.md)

## DeepSeek

[Адаптер](backend/deepseek.py) по умолчанию работает в режиме mock. Поиск по реквизитам и OCR работает локально. Для ответа по содержанию через DeepSeek нужны согласованные фрагменты и согласие на отправку вопроса.

После согласования условий API и передачи данных задайте переменные процесса по [.env.example](.env.example). Для запуска с локальным `.env` добавьте к команде Uvicorn `--env-file .env`. Сетевой режим и правила разрешения выдержек описаны в [инструкции ядра](docs/core/search.md). [Условия DeepSeek API](https://cdn.deepseek.com/policies/en-US/deepseek-open-platform-terms-of-service.html)
