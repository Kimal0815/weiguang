# 可以合法使用的模型和动作资源（2026-12-01 调查）

> 由助手联网查证。标"已看原页"的是打开了授权页面；其余是搜索摘要或推断。条款可能变，正式发布前要再核对一次。没有下载过任何文件。

## 模型

| 资源 | 风格 | 授权 | 能否随程序分发 | 获取 |
|---|---|---|---|---|
| VRoid 早期示例（β 版 AvatarSample 1–4，以及 base_female、base_male 等） | 二次元，VRoid 画风，质量不错 | CC0，pixiv 已放弃全部权利（已看原页） | 可以，付费程序也可以 | OpenGameArt 有免登录镜像，每个 11–17 MB 的 zip，VRM 0.x：https://opengameart.org/content/vroid-studio-cc0-models |
| VRoid 现行预设 AvatarSample_A/B/C | 二次元，官方里最好看的 | 可商用、可修改、可再分发；**禁止收费再分发**、禁止改成 CC0（已看原页） | 免费程序可以；付费程序有风险，要先问 pixiv | VRoid Hub，需要 pixiv 登录 |
| Seed-san | 吉祥物风，不是美少女 | VRM Public License 1.0 | 取决于文件里的授权设置，没读 | GitHub 直链，10.9 MB |
| Alicia Solid | 二次元，质量高 | 个人可商用；"用户"不含公司；原始模型能否再分发不明确 | 不建议打包 | Niconi 立体，需登录 |
| Open Source Avatars（ToxSam） | 低面数、Q 版、元宇宙风 | 多数合集 CC0 | 可以 | Arweave 直链 |
| 自己用 VRoid Studio 捏的 | 自定 | 导出的模型可商用、可出售 | 可以 | 要人动手操作软件 |

pixiv 帮助页：https://vroid.pixiv.help/hc/en-us/articles/4402614652569 、 https://vroid.pixiv.help/hc/en-us/articles/4402394424089

## 动作

| 资源 | 内容 | 授权 | 能否随程序分发 | 格式 |
|---|---|---|---|---|
| Quaternius Universal Animation Library | 120 多个人形动作 | CC0（已看原页） | 可以 | FBX / GLB，要转成 VRMA 或在程序里重定向 |
| CMU 动作捕捉库 | 大量真人动作捕捉 | 可放进商业产品，不能直接转卖数据 | 可以 | ASF/AMC、BVH；vrm-c 的 bvh2vrma（MIT，网页工具）可转 VRMA |
| pixiv 官方 VRMA 7 种动作 | 展示全身、打招呼、比耶、射击、转圈、模特姿势、蹲下 | 免费，可商用，要署名；**禁止以可被提取的状态再分发**（已看原页） | **不能直接打包**；可以让每个用户自己下载放进角色包 | VRMA，BOOTH 下载，需 pixiv 登录：https://booth.pm/en/items/5512385 |
| Mixamo | 大量动作 | 可用于商业项目，但不能分发原始动作文件 | 网页程序里的文件能被提取，属于灰色地带，不用 | FBX，需 Adobe 账号 |
| Bandai Namco Research 数据集 | 动作捕捉 | CC BY-NC，禁止商用 | 不能 | BVH |

## 建议

1. 模型：先下载 CC0 的 VRoid 早期示例，挑一两个当自带角色的模型，再用 `look.json` 配色。
2. 动作：先试 CMU → bvh2vrma 这条路做几个待机和手势动作；Quaternius 作为备选。
3. pixiv 的 7 种动作：在说明里告诉用户可以自己下载放进 `motions/`。

## 没核实的

VRoid Hub 和 BOOTH 是否一定要登录；CC0 镜像里 Shino、Fumiriya 两个模型的出处；Mixamo 的正式法律条款；CMU 条款的完整原文；Seed-san 文件内的授权设置。
