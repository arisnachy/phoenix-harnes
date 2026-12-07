# Agent Note: 将 Windows 探针的工作目录移到运行时目录之外

Status: implemented

[English](2026-11-27-windows-reality-probe-directory.md) | 中文

## 问题

一个 PowerShell 温度探针和一个输入空闲探针在原 Phoenix Host 退出后仍在运行。它们都继承了 Host 的运行时目录作为工作目录。Git 移除注册后，Windows 仍保持该目录打开，因此这个运行时继续占用更新配额。

## 决策

为原生 Windows Reality Context 探针显式指定用户主目录下的工作目录。探针仍使用已有的绝对路径定位可执行文件，并保留现有的超时设置。

## 备选方案

运行时清理无法释放仍由存活进程持有的目录句柄。仅根据目录名终止任意子进程，可能影响其他应用。

## 影响

仍在运行的探针不会再因占用工作目录而阻碍退役 Host 的运行时目录回收。
