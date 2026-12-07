# Agent Note: 接管先前的 Windows Phoenix Host

Status: implemented

[English](2026-10-18-phoenix-previous-host-takeover.md) | 中文

## Problem

以前的启动流程无法停止由独立的 `phoenix-runtime-*` 目录或同一个官方检出目录监管的现有 Host，因为旧的交接实现要求存在另一个较旧的官方 Git 检出目录。

## Decision

更新后的启动程序可识别持久根目录以及由检出目录 Git common-dir 哈希派生的运行时命名空间。它保留对所有者、命令行、TCP 监听器、监管进程和 PID 创建时间的检查。在退出既有 Host 前，会先关闭已确认属于该 Host 的已安装 Phoenix.exe 外壳。其他应用程序仍保有自己的端口。

## Alternatives considered

要求必须切换到另一个官方检出目录被拒绝，因为独立 runtime 可能属于同一检出。仅凭端口所有权终止监听进程也被拒绝，因为它可能停止其他应用；接管仍要求通过现有所有者、命令行、监管进程和 PID 创建时间检查。

## Consequences

Phoenix 可以在运行时目录布局转换后接管已验证且属于本检出目录的 Host，同时保留无关监听器与应用程序。
