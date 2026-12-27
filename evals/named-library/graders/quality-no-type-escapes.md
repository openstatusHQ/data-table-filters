---
type: regex
weight: 1
target:
  source: file
  path: eval-snapshot.txt
match: not_contains
pattern: '\bas any\b|:\s*any\b|<any>|\bany\[\]|@ts-ignore|@ts-expect-error|@ts-nocheck'
---
