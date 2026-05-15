# Codex Design Spec Figma Plugin
## 功能

- 读取当前 Figma 选区。
- 遍历图层树。
- 提取尺寸、位置、center offset、文字、fill、corner radius、effects、blend mode。
- 生成 Codex-friendly Markdown Design Spec。
- 在插件 UI 中复制结果。

## 使用

1. 打开 Figma Desktop。
2. 进入 `Plugins > Development > Import plugin from manifest...`。
3. 选择本目录的 `manifest.json`。
4. 在画布中选中一个 Frame、Group、Component 或多个图层。
5. 运行 `Codex Design Spec`。
6. 点击 `Copy`，把 Markdown 粘贴给 Codex。