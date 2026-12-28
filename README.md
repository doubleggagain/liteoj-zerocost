# LiteOJ — 基于 Vercel + Render + Neon 的零成本在线评测与题单训练平台

专为信息学奥赛（CSP-J/S、GESP、NOIP）日常教学、班级作业题单与算法刷题设计的 **永久 $0/月** 全栈在线评测系统（Online Judge）。

## 一、核心架构与零成本防爆设计

| 层级 | 托管平台（免费档） | 核心技术与防超额机制 |
| :--- | :--- | :--- |
| **前端工作台** | **Vercel Hobby** (`rootDirectory: frontend`) | 零外部国外 CDN 依赖（国内网络毫秒级直连），通过 `vercel.json` Edge Rewrites 同源反代 `/api/*` 与 `/ops/api/*`，零跨域延迟；首屏打开自动静默探活 `/api/health` 提前唤醒 Render 容器。 |
| **业务与评测沙盒** | **Render Free Docker** (新加坡区, `0.1 CPU / 512 MB RAM`) | FastAPI + 单并发 `asyncio.Semaphore(1)` 串行编译评测（峰值内存严格低于 `380 MB` 防 OOM）；使用独立子进程 `resource.setrlimit` + `os.wait4` 统计真实内核 CPU 耗时 (`ru_utime + ru_stime`) 与峰值内存 (`ru_maxrss`)，消除 `0.1 CPU` 时间片限流造成的冤假 TLE；彻底剥离子进程环境变量密钥并支持 `nobody` 降权与编译期 `#include` 路径注入拦截。 |
| **持久化与高密题库** | **Neon Free PostgreSQL** (新加坡区, `1 GB 存储 / 100 CU-hrs`) | 采用 `asyncio.Event` 事件唤醒 + `psycopg_pool(min_size=0, max_idle=60s)`，无提交时 **0 SQL 查询、0 活跃连接**，闲置 5 分钟自动缩容至 `0 CU`；测试点采用 `zlib` Level-6 压缩存入 `BYTEA`，配合 Render `/tmp` 64 MB 本地 LRU 缓存（比对 32 字节 SHA-256 命中即零出网流量）。 |

## 二、内置完整功能清单

1. **学生刷题前台 (`/`)**
   - **题库大厅**：按题号、标题、算法标签、四档难度检索，实时显示个人 `AC` 或最高 OI 得分标记。
   - **专题与作业题单 (`/lists`)**：支持题单分类、个人闯关进度条、**题单专属班级完成度排行榜**（展示每位学员在题单内各题得分矩阵），进入题目后顶部自带**「上一题 / 下一题 / 返回题单」**闯关导航条。
   - **左右分栏做题工作台**：内置 Markdown 与 LaTeX 数学公式渲染、样例一键复制与一键填入自测、`C++17 (-O2)` / `Python 3` 代码本地 `localStorage` 自动保存、**在线自测运行**、**OI 百分制得分 + 单点耗时内存彩色矩阵**、以及支持「随时公开 / AC 后解锁」的题解标签页。
2. **教师与运营后台 (`/ops`)**
   - **无状态会话鉴权**：凭 `OPS_TOKEN` 登录（HMAC-SHA256 签名，Render 容器休眠重启不掉线）。
   - **Neon 1 GB 水位实时监控**：实时查看库体积、测试点压缩前后对比、一键清理临时访客与压缩历史非 AC 冗余记录。
   - **题单可视化编排**：新建/编辑/排序/隐藏题单，支持点选题库题目快速成单。
   - **题库在线编辑与 HydroOJ `.zip` 批量导入**：支持上传包含 `problem.yaml`、`problem_zh.md`、`testdata/*.in/*.out` 的单题或多题 `.zip` 包，并可指定**导入后自动归入目标题单**。
   - **班级账号管理**：支持注册/游客开关、单个开号、**1~100 人批量生成账号（一键复制或导出 CSV 名单）**、重置密码踢下线与停用启用。

## 三、四步零成本上线指南（全程约 5 分钟）

### 第 1 步：创建 Neon 免费数据库
1. 登录 Neon 控制台新建项目，Region 选择 **AWS Asia Pacific (Singapore)**（与 Render 同区低延迟）。
2. 复制 Pooled 或 Direct 连接串 `postgresql://...` 作为 `DATABASE_URL`（表结构与内置 5 道经典 OI 种子题、3 套示范题单会在后端首次启动时自动完成迁移灌库）。

### 第 2 步：推送代码至 GitHub 并部署 Render 评测后端
1. 将本工程推送到你的 GitHub 仓库（私有或公开均可）。
2. 登录 Render 控制台 → **New +** → **Web Service**（或 **Blueprint** 自动识别 `render.yaml`），连接该 GitHub 仓库：
   - **Runtime**: `Docker`
   - **Region**: `Singapore (Southeast Asia)`
   - **Instance Type**: `Free` (`0.1 CPU / 512 MB RAM`)
   - 配置两个必填环境变量：
     - `DATABASE_URL`：粘贴第 1 步的 Neon PostgreSQL 连接串
     - `OPS_TOKEN`：设置一个高强度教务后台管理密码（如 `KbcOj_2027_Admin!`）
     - `SECRET_KEY`：任意随机长字符串（用于签名登录会话）
3. 部署成功后记录下 Render 分配的后端域名，例如 `https://liteoj-judge-api.onrender.com`，访问 `/api/health` 返回 `{"ok":true}` 即就绪。

### 第 3 步：修改反代地址并部署 Vercel 前端
1. 打开仓库中的 `frontend/vercel.json`，将两处 `https://YOUR-RENDER-SERVICE.onrender.com` 替换为你第 2 步实际的 Render 域名并提交推送。
2. 登录 Vercel 控制台 → **Add New Project** 导入同一 GitHub 仓库：
   - **Root Directory** 设为 `frontend`
   - **Framework Preset** 选 `Other`（无需任何 Build Command）
3. 点击 **Deploy**，5 秒即可发布完成；可在 Vercel 项目 `Settings -> Domains` 绑定自有二级域名（如 `oj.yourdomain.com`）实现国内高速直连。

### 第 4 步：进入教务后台发号与导入题单
访问 `https://你的域名/ops`，输入 `OPS_TOKEN` 即可管理注册/游客策略、批量导出班级学生 CSV 账号单、编排作业题单或批量上传 HydroOJ `.zip` 题库包。

## 四、本地一键开发调试（零 Postgres 依赖）

未配置 `DATABASE_URL` 时，后端会自动回退至本地 SQLite 数据库（`/tmp/zerocost_oj_local.db`）并直接托管前端静态页面：

```bash
pip install -r backend/requirements.txt
OPS_TOKEN=admin123 uvicorn backend.main:app --reload --port 8000
```

浏览器打开 `http://127.0.0.1:8000` 即可体验学生前台，打开 `http://127.0.0.1:8000/ops`（密码 `admin123`）即可进入教务后台。
