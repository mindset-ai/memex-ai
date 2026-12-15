from datetime import date
from invoices import Invoice, overdue, total
def test_total():
    assert total([Invoice(1, "a", 2, date(2026, 1, 1))]) == 2
def test_overdue():
    assert overdue([Invoice(1, "a", 2, date(2026, 1, 1))], date(2026, 3, 1))
