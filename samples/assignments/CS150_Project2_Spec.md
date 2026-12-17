# CS 150 Project 2: Library Checkout System

**Language:** Python 3.11 or newer, standard library only
**Starter code:** `cs150_project2_starter.py`
**Milestone 1 due:** one week after this spec is posted
**Final due:** two weeks after Milestone 1
**Weight:** 15% of your course grade (Milestone 1 is 3 of those points)

Most students report 8 to 12 hours for the whole project. Students who start in the last three days report 15 or more.

## The task

Build a small command-line system that a branch library could use to track books, members and loans.

### Milestone 1: the data model (graded on tests)

1. Finish the `Book`, `Member` and `Loan` classes in the starter file.
2. `Library.check_out(isbn, member_id)` refuses a book that is already out, a member with 3 books out, and a member who owes more than $5.00 in fines.
3. `Library.check_in(isbn, on_date)` records the return and charges $0.25 per day late (14 day loan period).
4. Write at least 12 unit tests with `unittest`. Cover every refusal above and a late return across a month boundary.

### Final: the program

5. A menu-driven command-line interface: add book, add member, check out, check in, search by title or author, list overdue loans.
6. Save and load everything to one JSON file so data survives a restart. A missing or corrupt file must not crash the program.
7. A `README.md` that explains how to run the program and the tests.
8. A short reflection (300 words): one design decision you would change and why.

## Grading

| Part | Points |
|---|---|
| Milestone 1 tests pass (our hidden tests) | 20 |
| Your own tests | 10 |
| CLI works for every menu option | 25 |
| JSON save and load, including bad files | 15 |
| Code style and docstrings | 15 |
| README and reflection | 15 |

## Rules

- Work alone. You may discuss ideas, but every line of code must be yours.
- Do not use third-party packages.
- Submit through the course autograder. You get 5 submissions per milestone before a penalty applies.
