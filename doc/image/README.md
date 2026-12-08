# 文档图片

`doc/image/` 存放文档专用的图片。应用内已经在用的资源（收款码、图标等）留在原目录，文档直接引用，不复制到这里。

## 目录结构

<!-- doc-tree:start -->
```text
classnest/
└── doc/
    └── image/
        ├── README.md
        ├── common/
        ├── user/
        │   └── README.md
        ├── development/
        └── readme/
            ├── root/
            ├── doc/
            ├── development/
            │   ├── main-process/
            │   ├── backend/
            │   ├── frontend/
            │   └── testing/
            ├── user/
            ├── testjs/
            └── student-frontend/
```
<!-- doc-tree:end -->

- `common/`：被 2 篇以上文档引用的图片，文件名直接表达内容，如 `undo-flow.png`。
- `user/`、`development/`：只被 1 篇文档引用时，按文档路径镜像，目录名取对应文档的主名（如 `doc/user/13-seats.md` 对应 `user/13-seats/`）。
- `readme/`：按 README 所在路径镜像。根 README 用 `root/`，其余按相对路径对应，如 `doc/development/backend/README.md` 对应 `readme/development/backend/`。
- 目录为空时放 `.gitkeep` 占位，等有图再填。

## 存放规则

- 一张图只放一份。多处引用时放 `common/`，各处都引用同一路径；不要为每个引用方复制副本。
- 应用内已经在用的资源不进本目录。收款码在 `student-frontend/public/`，图标在 `student-frontend/public/` 与 `electron/`，文档直接引用这些路径。
- 图片文件名用小写英文与连字符，序号前缀表示展示顺序，如 `01-overview.png`、`02-detail.webp`。
- 优先 WebP，其次 PNG；截图保留原始尺寸，不在文件名里写分辨率。

## 在文档里引用

- 根 `README.md`：`doc/image/common/undo-flow.png`。
- `doc/user/13-seats.md`：`../image/user/13-seats/01-overview.png`。
- `doc/development/backend/routes.md`：`../../image/development/routes-overview.png`。
- 应用内已有资源照原路径引用，如根 `README.md` 里的 `student-frontend/public/wechatpay.webp`。

`npm run docs:verify` 的死链检查覆盖图片路径，移动图片后要同步改掉所有引用它的文档。
