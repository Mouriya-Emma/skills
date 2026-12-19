---
alwaysApply: true
harnesses: [omp, claude]
---

# 临时工作区只建在 /tmp

禁止在 `/tmp` 以外的目录创建临时工作区。

只有严肃的文档和设计类工作，临时步骤保存在worktree或者工作目录的.tmp中，正常的开发和日常工作严禁使用本规则
