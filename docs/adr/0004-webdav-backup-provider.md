---
title: ADR-0004：BackupProvider 扩展边界（本期仅 Git）
description: 本期撤回其他存储 Provider 的实现，仅保留 Git，同时固定后续扩展所需的数据、身份和事务边界
owner: maintainers
updated: 2026-11-27
---

# ADR-0004：BackupProvider 扩展边界（本期仅 Git）

> 状态：已变更。撤回本期 WebDAV 实现；当前唯一具体 BackupProvider 是 Git。

## 1. 范围决策

本期不实现 WebDAV、OSS、S3 或其他存储 Provider。此前工作树中的 WebDAV 单向发布实现、公开 npm 子路径、专用状态、传输模块和测试全部撤回，不保留实验性开关或未经实现的 API。

原因是本期只交付 Git 的备份与选择性同步，不投入其他存储协议的认证、能力差异、恢复和生命周期管理。Git 的备份、恢复、central store、projection 和 durable selective sync 不因本次撤回而改变。

## 2. 保留的真实扩展边界

### 2.1 Provider-neutral 备份数据

`ProjectBackupManifest`、`harnessmith-project-backup`、资源分类、`sourceDigest`、`bundleDigest` 和 `inspectProjectBackup` 不绑定 Git 协议。它们继续负责路径、普通文件身份、资源全集、UTF-8、secret 和 digest 校验，是未来 Provider 可复用的数据边界，而不是为某个远端定制的格式。

### 2.2 身份与恢复边界

`projectId`、设备本地 binding、remote alias、目标冲突检查和 proposal-first restore 独立于具体存储协议。绝对路径 binding、restore journal 和设备状态不进入 bundle，也不由远端正文授权。

`backup sync` 消费已经完整 inspect 的本地 bundle；它不宣称把不同远端协议统一成实时、多主同步，也不要求未来的远端实现复用 Git 的 ref 布局。

### 2.3 Provider 本地状态与事务

Git 的配置和状态使用 `provider: 'git'`、per-project operation lock 和独立的设备状态目录。快照在 Memory owning lock 内生成，网络操作离开 Memory 写事务。其他 Provider 未来应拥有独立的状态记录、错误分类和恢复 journal，不能借助修改 Git 配置获得授权，也不能共享一个隐式的全局远端锁。

当前 CLI `backup remote set/enable/disable/run/status` 只表达 Git 能力；`backup export/inspect/restore` 和本地 bundle proposal 继续承担 provider-neutral 工作流。

## 3. 后续扩展规则

新增存储方式必须先通过独立 ADR，逐项确定：

1. 凭据进入方式、日志脱敏和持久化禁止项；
2. create-only、内容完整性、并发覆盖保护和不可信响应校验；
3. 超时、预算、重试、认证失败、冲突及不可恢复错误分类；
4. 发布、获取、恢复、保留和删除分别是否属于该期范围；
5. provider 自己的 proposal、journal、回滚和跨设备身份校验；
6. 单元测试、打包产物测试和与实际声明相匹配的受控集成测试。

不为未来 Provider 预留空实现、未使用接口、动态加载器或 npm 子路径。bundle、manifest 和远端内容不得获得代码执行、Provider 动态选择或权限升级能力。只有独立 ADR 获得实施授权后，才增加对应 CLI、公开 API、配置和实现。

## 4. 撤回与验收边界

- 移除 WebDAV 实现、专用测试、构建入口、公开导出和不再使用的 HTTP 依赖。
- 保留 Git、通用 bundle/schema、identity、digest、恢复和 selective sync 的全部现有回归。
- `git-only-provider-boundary.test.ts` 固化本期无其他 Provider 实现及本扩展决策。
- 本决策不宣称任何非 Git 存储的连通性、安全性、同步或恢复能力已经实现或验证。
