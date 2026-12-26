## 2026-12-26 - Reuse fuzzy-match working rows

`calculateSimilarity` reuses two rows of working memory when comparing scanned purchase-order lines with product names. Product setup uses the same calculation for vendor and manufacturer suggestions. Scoring rules and match thresholds are unchanged.

In local Chromium, matching 100 synthetic scanned names against 2,000 similar products took 393 ms, down from 803 ms. Both runs returned the same 14 matches and scores. Tests cover odd and even string lengths, UTF-16, empty strings, substrings, and tied candidates.
