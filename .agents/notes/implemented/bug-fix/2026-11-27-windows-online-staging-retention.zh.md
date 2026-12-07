# Agent Note: 在联机清理期间保留 Windows 暂存 worktree

Status: implemented

[English](2026-11-27-windows-online-staging-retention.md) | 中文

## 问题

联机存储清理可能在检查空闲状态之后、下一次构建之前移除更新器的暂存 worktree。在 Windows 上，移除 Git worktree 还可能先丢失 Git 元数据，却留下目录。未经验证的标准路径目录和较早留下的隔离目录会阻止后续暂存。

## 决策

自动联机清理期间保留当前暂存 worktree。正常关闭或受保护的离线修复期间，使用现有的暂存保护和进程检查来回收它。只有确认 worktree 路径已消失，才计为移除成功。

## 备选方案

仅枚举进程无法在 Git 执行移除的过程中独占 worktree。自动删除未经验证的暂存目录会丢弃归属尚未确定的数据。

## 影响

Host 联机期间，监视器可以复用暂存缓存。空闲的暂存目录仍可离线回收。
