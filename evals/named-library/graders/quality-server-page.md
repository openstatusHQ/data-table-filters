---
type: regex
weight: 1
target:
  source: file
  path: src/app/logs/page.tsx
match: not_contains
flags: m
pattern: '^\s*["'']use client["'']'
---
