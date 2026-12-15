"""Invoice store and reporting for the billing service."""
import json
from dataclasses import dataclass
from datetime import date


@dataclass
class Invoice:
    id: int
    customer: str
    amount: float
    issued: date
    status: str = "open"


def load_invoices(path):
    with open(path) as f:
        rows = json.load(f)
    return [Invoice(r["id"], r["customer"], r["amount"], date.fromisoformat(r["issued"]), r.get("status", "open")) for r in rows]


def total(invoices):
    return sum(i.amount for i in invoices)


def overdue(invoices, today):
    return [i for i in invoices if i.status == "open" and (today - i.issued).days > 30]


if __name__ == "__main__":
    inv = load_invoices("invoices.json")
    print(f"{len(inv)} invoces, total {total(inv):.2f}")
