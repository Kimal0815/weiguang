# Third-party notices / 第三方组件

| Component | License | Used for |
|---|---|---|
| [three.js](https://github.com/mrdoob/three.js) | MIT | 3D rendering |
| [@pixiv/three-vrm](https://github.com/pixiv/three-vrm) | MIT | Loading VRM characters |
| [@pixiv/three-vrm-animation](https://github.com/pixiv/three-vrm) | MIT | VRM animation clips |
| [@mediapipe/tasks-vision](https://github.com/google-ai-edge/mediapipe) and its face / gesture models | Apache-2.0 | Optional camera features, run locally |
| [ws](https://github.com/websockets/ws) | MIT | WebSocket server |
| [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript) | Apache-2.0 | Calling Claude models |
| [Electron](https://github.com/electron/electron) | MIT | Desktop character window |
| VRoid AvatarSample_D and AvatarSample_E (built-in characters "Lan" and "Cheng") | CC0 (rights waived by pixiv; the files' own license metadata allows redistribution, modification and commercial use) | Built-in character models |

Each component keeps its own license; the Business Source License in `LICENSE`
covers only the code and content written for this project.

Speech recognition (Deepgram), speech synthesis (Cartesia) and chat models
(Anthropic, DeepSeek, or any OpenAI-compatible endpoint) are online services
used with the user's own keys; they are not distributed with this project.
