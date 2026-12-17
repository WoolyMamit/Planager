"""CS 150 Project 2 starter code: Library Checkout System.

Fill in every TODO. Do not change the names or signatures that the
autograder calls: Book, Member, Loan, Library.check_out, Library.check_in.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

LOAN_DAYS = 14
FINE_PER_DAY = 0.25
MAX_LOANS = 3
MAX_FINES = 5.00


@dataclass
class Book:
    isbn: str
    title: str
    author: str
    # TODO: track whether the book is currently checked out


@dataclass
class Member:
    member_id: str
    name: str
    fines_owed: float = 0.0
    # TODO: track this member's current loans


@dataclass
class Loan:
    isbn: str
    member_id: str
    checked_out: date
    returned: date | None = None

    def due_date(self) -> date:
        # TODO: a loan is due LOAN_DAYS after checkout
        raise NotImplementedError

    def days_late(self, on_date: date) -> int:
        # TODO: zero if returned on or before the due date
        raise NotImplementedError


@dataclass
class Library:
    books: dict[str, Book] = field(default_factory=dict)
    members: dict[str, Member] = field(default_factory=dict)
    loans: list[Loan] = field(default_factory=list)

    def add_book(self, book: Book) -> None:
        self.books[book.isbn] = book

    def add_member(self, member: Member) -> None:
        self.members[member.member_id] = member

    def check_out(self, isbn: str, member_id: str, on_date: date | None = None) -> Loan:
        """Lend a book. Raise ValueError with a clear message when refused."""
        # TODO: refuse if the book is out, the member has MAX_LOANS loans,
        # or the member owes more than MAX_FINES
        raise NotImplementedError

    def check_in(self, isbn: str, on_date: date) -> float:
        """Return a book and give back the fine charged for this loan."""
        # TODO: close the loan and add FINE_PER_DAY for each late day
        raise NotImplementedError


if __name__ == "__main__":
    # TODO (final): replace this with the menu-driven CLI
    lib = Library()
    lib.add_book(Book("9780143127550", "The Overstory", "Richard Powers"))
    print(f"{len(lib.books)} book(s) loaded")
