## [2.9.1](https://github.com/jwu/pi-subagents/compare/v2.9.0...v2.9.1) (2026-12-29)


### Performance Improvements

* index running tools and reuse completed progress rows ([51c23ac](https://github.com/jwu/pi-subagents/commit/51c23acb1df8d1b687ccf355f9a2982b7883e7b4))

# [2.9.0](https://github.com/jwu/pi-subagents/compare/v2.8.0...v2.9.0) (2026-12-26)


### Features

* accept inline agent profiles in subagent ([131b44f](https://github.com/jwu/pi-subagents/commit/131b44fb2a28d990268bad65befda353fa019d0b))

# [2.8.0](https://github.com/jwu/pi-subagents/compare/v2.7.1...v2.8.0) (2026-12-26)


### Features

* report subagent usage to the parent Pi session ([e3b245c](https://github.com/jwu/pi-subagents/commit/e3b245c7fe5f125a6375904b0c88a97a05c33036))

## [2.7.1](https://github.com/jwu/pi-subagents/compare/v2.7.0...v2.7.1) (2026-12-22)


### Bug Fixes

* dispose the model runtime after each subagent run ([8616c22](https://github.com/jwu/pi-subagents/commit/8616c224f8e92d7c7d91e56996ed00155ac9d4d2))

# [2.7.0](https://github.com/jwu/pi-subagents/compare/v2.6.1...v2.7.0) (2026-12-08)


### Features

* let callers select an allowed thinking level ([c877aaf](https://github.com/jwu/pi-subagents/commit/c877aafb147ff5841783731777427cfdc51a4398))

## [2.6.1](https://github.com/jwu/pi-subagents/compare/v2.6.0...v2.6.1) (2026-11-26)


### Bug Fixes

* show agent definition warnings in the Pi UI ([c39d419](https://github.com/jwu/pi-subagents/commit/c39d419a1b7a8f90631102a907b729dc1976844c))

# [2.6.0](https://github.com/jwu/pi-subagents/compare/v2.5.0...v2.6.0) (2026-11-25)


### Features

* count maxDepth from each agent and share the delegation scope contract ([e9cfa9e](https://github.com/jwu/pi-subagents/commit/e9cfa9eae362f2c464af87667149628a7ef57d18))

# [2.5.0](https://github.com/jwu/pi-subagents/compare/v2.4.0...v2.5.0) (2026-11-24)


### Features

* allow callers to select subagent models ([095e940](https://github.com/jwu/pi-subagents/commit/095e9406b44339d63273d533070c4e452c20ff05))

# [2.4.0](https://github.com/jwu/pi-subagents/compare/v2.3.1...v2.4.0) (2026-11-23)


### Features

* 使用共享 Agent 配置与提示词库 ([7247d70](https://github.com/jwu/pi-subagents/commit/7247d7015a991555c2670422c945c722cefd01fa))

## [2.3.1](https://github.com/jwu/pi-subagents/compare/v2.3.0...v2.3.1) (2026-11-21)


### Bug Fixes

* **deps:** 对齐 pi 1.6.0 依赖范围并更新会话测试 ([24e72ac](https://github.com/jwu/pi-subagents/commit/24e72ac9a584a74eb475ac297fc3170c81d340f1))

# [2.3.0](https://github.com/jwu/pi-subagents/compare/v2.2.3...v2.3.0) (2026-11-09)


### Features

* show elapsed and per-tool durations in subagent results ([e672891](https://github.com/jwu/pi-subagents/commit/e672891bca43522141f1be4af0cc0615bd184a79))

## [2.2.3](https://github.com/jwu/pi-subagents/compare/v2.2.2...v2.2.3) (2026-09-18)


### Bug Fixes

* keep subagent warnings in tool details ([2168ab0](https://github.com/jwu/pi-subagents/commit/2168ab010109af3119780dc28a110dbc7baa12c9))
* throttle concurrent subagent progress updates ([46807f5](https://github.com/jwu/pi-subagents/commit/46807f5f3f2d15dab7f0d79fa4710ecf3f6cf572))

## [2.2.2](https://github.com/jwu/pi-subagents/compare/v2.2.1...v2.2.2) (2026-09-04)


### Bug Fixes

* surface subagent assistant-turn failures ([b9a3013](https://github.com/jwu/pi-subagents/commit/b9a3013ef9577fea1f634d9fda7b82c4ad09074d))

## [2.2.1](https://github.com/jwu/pi-subagents/compare/v2.2.0...v2.2.1) (2026-08-24)


### Bug Fixes

* support bundled pi CLI invocation ([0651956](https://github.com/jwu/pi-subagents/commit/065195604d1d3b54ea2810f10d20049c4023daf9))

# [2.2.0](https://github.com/jwu/pi-subagents/compare/v2.1.1...v2.2.0) (2026-08-06)


### Features

* inject runtime tools automatically ([eac6f01](https://github.com/jwu/pi-subagents/commit/eac6f01b4f27e463cba7623fede2602498de421d))

## [2.1.1](https://github.com/jwu/pi-subagents/compare/v2.1.0...v2.1.1) (2026-07-21)


### Bug Fixes

* migrate model registry to Pi 0.80 runtime ([00026d6](https://github.com/jwu/pi-subagents/commit/00026d6e6aaea112896f358c0f86d20f48e73318))

# [2.1.0](https://github.com/jwu/pi-subagents/compare/v2.0.0...v2.1.0) (2026-06-17)


### Features

* support forked subagent sessions ([50f27f5](https://github.com/jwu/pi-subagents/commit/50f27f5ea45f559f0125944f4f42c8c955cddd49))

# [2.0.0](https://github.com/jwu/pi-subagents/compare/v1.5.0...v2.0.0) (2026-06-16)


* feat!: clarify systemPrompt replace semantics ([5cdb603](https://github.com/jwu/pi-subagents/commit/5cdb603e814b966f43fa0537dae5ac90799233b7))


### BREAKING CHANGES

* systemPrompt: replace now preserves pi context files.
Use systemPrompt: replace-all for the previous isolated behavior.

# [1.5.0](https://github.com/jwu/pi-subagents/compare/v1.4.0...v1.5.0) (2026-06-03)


### Features

* support extended thinking levels ([0721713](https://github.com/jwu/pi-subagents/commit/07217133b20b37c5e2c5a4a3c262b7cf6cabc242))

# [1.4.0](https://github.com/jwu/pi-subagents/compare/v1.3.0...v1.4.0) (2026-06-02)


### Features

* support wildcard skills ([962eaa4](https://github.com/jwu/pi-subagents/commit/962eaa486cd73342629cfecf4e7bcc8a1ceb4710))

# [1.3.0](https://github.com/jwu/pi-subagents/compare/v1.2.0...v1.3.0) (2026-06-02)


### Bug Fixes

* filter available subagents by allowed agents ([adc6025](https://github.com/jwu/pi-subagents/commit/adc60252d96ef532719a0da1c128a8e433c74bb7))
* preserve append-mode subagent context ([ada0a26](https://github.com/jwu/pi-subagents/commit/ada0a264565d686917b73126301884345f824bce))


### Features

* add debug subagent prompt command ([1c49d43](https://github.com/jwu/pi-subagents/commit/1c49d43af9569856407e2a97d512d9d3b617e6d9))
* default subagent prompts to append ([5693c17](https://github.com/jwu/pi-subagents/commit/5693c17b2aea4244b106bff82fe7ebd5c954322c))
* export subagent debug prompts from frontmatter ([afe8b23](https://github.com/jwu/pi-subagents/commit/afe8b23700b9a86ef1db97463225cd828f884026))
* resolve package skills for subagents ([48651e1](https://github.com/jwu/pi-subagents/commit/48651e15010c501cacec9a2e71771a13c0e7c9ab))

# [1.2.0](https://github.com/jwu/pi-subagents/compare/v1.1.0...v1.2.0) (2026-06-02)


### Features

* agent skills frontmatter support ([e479b0c](https://github.com/jwu/pi-subagents/commit/e479b0cc57c8097a89f73b491c32a099ba56bc77))
* expose available subagents in prompts ([047035a](https://github.com/jwu/pi-subagents/commit/047035a49e9749dc719a97f2556be9f60551cf97))

# [1.1.0](https://github.com/jwu/pi-subagents/compare/v1.0.1...v1.1.0) (2026-05-31)


### Features

* **subagent:** list available agents in system prompt Guidelines ([317ed58](https://github.com/jwu/pi-subagents/commit/317ed5845379d3edd535bc03dab8460b29a82164))

## [1.0.1](https://github.com/jwu/pi-subagents/compare/v1.0.0...v1.0.1) (2026-05-31)


### Bug Fixes

* add spacing before subagent result status ([21932f5](https://github.com/jwu/pi-subagents/commit/21932f5cc7a59f504c60f36a6375f322c46acf8c))

# 1.0.0 (2026-05-30)


### Bug Fixes

* simplify subagent tool log rendering ([aea9cfe](https://github.com/jwu/pi-subagents/commit/aea9cfea9c53ea62273a5be41bd923b20522c833))
* **subagent:** move usage summary after markdown output in expanded mode ([8fecce0](https://github.com/jwu/pi-subagents/commit/8fecce0ae2d318e101e75e3484b7d3010fddcdb5))


### Features

* add subagent extension core ([b524b4e](https://github.com/jwu/pi-subagents/commit/b524b4e1f8acb175360e526e99b4f52ca43ee460))
* improve subagent progress rendering ([92f40b6](https://github.com/jwu/pi-subagents/commit/92f40b60730d44b459970580ba675c1d020303dd))
* improve subagent result rendering ([699587f](https://github.com/jwu/pi-subagents/commit/699587fd9aed6cd5f59780e1d2ee21aeb8d1a304))
* **render:** 折叠态输出摘要改为原始文本截断，与 builtin 工具一致 ([18de536](https://github.com/jwu/pi-subagents/commit/18de5367b25f70035404911d31446bbabb340d1b))

# Changelog

## [1.0.0] - 2026-05-29

### Added
- Initial project scaffolding
