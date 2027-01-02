## 2027-01-02 — Jobs: a discontinued product's label limit is checked even when the first read of it fails

- The job page reads each product's label maximum on its own. When that read failed, a discontinued product counted as having no maximum, so a rate above the label got no warning, and no block where blocking is on. The page now uses the maximum from the product's own details, which it already needs before it saves (issue 4784, part 2).
- Active products were not affected. No database change.
