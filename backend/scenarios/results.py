from dataclasses import dataclass, field

from .models import (
    AIUse, Action, Coverage, Finding, FindingStatus, Issue, OperationId, OperationResult, Source, WebSource, WebStatus,
)


@dataclass
class Output:
    operation: OperationId
    summary: str = ""
    state: str = "completed"
    findings: list[Finding] = field(default_factory=list)
    sources: dict[str, Source] = field(default_factory=dict)
    web_status: WebStatus = "off"
    web_markdown: str = ""
    web_sources: list[WebSource] = field(default_factory=list)
    needs_web: bool = False
    actions: list[Action] = field(default_factory=list)
    limitations: list[Issue] = field(default_factory=list)
    errors: list[Issue] = field(default_factory=list)
    ai: AIUse | None = None
    coverage: Coverage = field(init=False)

    def __post_init__(self):
        self.coverage = Coverage(operation=self.operation)

    def add(self, status: FindingStatus, title: str, detail: str = "", sources=(), **kwargs):
        ids = []
        for source in sources:
            self.sources.setdefault(source.id, source)
            if source.id not in ids:
                ids.append(source.id)
        self.findings.append(Finding(
            operation=self.operation, status=status, title=title, detail=detail, source_ids=ids, **kwargs,
        ))
        return ids

    def limit(self, code, message):
        self.limitations.append(Issue(operation=self.operation, code=code, message=message))

    def error(self, code, message):
        self.errors.append(Issue(operation=self.operation, code=code, message=message))

    def unavailable(self, code, reason):
        self.state = "unavailable"
        self.summary = reason
        self.add("unavailable", reason, code=code)
        return self

    def row(self):
        return OperationResult(operation=self.operation, state=self.state, summary=self.summary)
