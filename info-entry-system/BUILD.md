# 信息录入系统 · 工程交接说明（BUILD）

单机离线的学生资助信息录入系统。Python 3.12 + Tkinter 单文件源码（`app.py`，仅标准库），
用 PyInstaller 在 Wine 里交叉打包成 Windows 64 位目录版程序。

**当前交付版本：2.2.0 最终版（2026-12-21）**，已通过代码评审返工、测试/安全修复、
复测与发布前终检（结论见 `docs/10`、`docs/11`）。

---

## 一、目录内容

| 文件/目录 | 说明 |
|---|---|
| `app.py` | 唯一源码，229,649 B / 5,011 行，含全部界面与逻辑（Tkinter/ttk） |
| `assets/app.ico`、`assets/icon_256.png` | 程序图标（打包时嵌入 exe） |
| `信息录入系统_Windows_x64_v2.2.0.zip` | **构建产物**（exe + `_internal` + 使用说明），11,460,571 B / 951 条目 |
| `release/信息录入系统_Windows_x64_v2.2.0_发布包.zip` | **对外分发包**（exe 不变 + 最终版说明 + 技术文档 + `SHA256SUMS.txt`），11,477,675 B / 953 条目，见第八节 |
| `release/发布凭证.txt` | 发布包清单、大小、sha256、验证命令与验证记录 |
| `使用说明.txt` | 面向最终用户的说明（2.2.0 最终版，随 zip 分发） |
| `技术文档.md` | 架构、数据模型、导入算法、错误处理、打包与测试索引 |
| `build.log` | 实际构建命令、环境、产物凭证、逐轮 Wine 实测记录 |
| `docs/01` ~ `docs/11`、`docs/13`、`docs/14` | 需求验收、技术方案、设计、开发交接、评审、返工、复核、测试安全、修复、复测、终检、文档交付、部署与上线流程 |
| `tests/regression.py` | 无头回归（stub 掉 tkinter，直接测 Store / 迁移 / 导入 / 取消 / 导出 / 删除备份 / 损坏恢复） |
| `screenshots/2.2.0/wine/`（37 张） | 打包后真实 exe 的 Wine 实测截图 |
| `screenshots/2.2.0/linux/`（15 张） | 源码在 Xvfb 下的走查截图（设计核对） |
| `信息录入系统_Windows_x64_v2.1.0.zip` | 旧版，仅作历史对照，**不是交付物**，不要分发 |

> 刻意**没有**保留 `dist*/InfoEntry/_internal/`（约 950 个文件、29 MB）；
> 需要运行时直接从 zip 解压即可，避免交接体积膨胀。

---

## 二、版本状态与产物凭证

- 版本：**2.2.0 最终版**（窗口标题显示「信息录入系统 2.2.0」），构建完成 2026-12-21。
- 功能范围：三模块（31 / 25 / 8 列）+ 新建表/重命名/删除 + 字段管理 + 查重 +
  三步批量导入（跳过 / 覆盖更新 / 填原因新增，支持逐行确认与中途停止）+
  数据目录迁移 + CSV/Excel 导出（公式注入防护）+ 单实例 + 旧数据迁移 + 全局异常友好化。

| 文件 | 大小 | sha256 |
|---|---|---|
| `app.py` | 229,649 B / 5,011 行 | `9a28f5675f38c94ffeeed2a43d4d1074c6395927a1bde0f77f2a25be21968021` |
| zip 内 `信息录入系统/信息录入系统.exe` | 2,285,309 B | `772392f0b5573f1bc35e76c509f6e0a55ca7b8b512c702f287ee625cbe281681` |
| `信息录入系统_Windows_x64_v2.2.0.zip` | 11,460,571 B / 951 条目 / 解压 27,329,557 B | `0a535f95f270ccd71c61627b3e8b74605fe91967bec721da4be701be801d84f7` |
| `release/…v2.2.0_发布包.zip` | 11,477,675 B / 953 条目 / 解压 27,367,407 B | `611f8abecae5fd41df26a8a0a1e631d90b3269932588399b64c3113d8e999002` |

- PE 头：`PE\0\0` / machine `0x8664`（x86-64）/ subsystem 2（GUI）。
- 同源：解 exe 内 PyInstaller CArchive 取 `app` 代码对象，与 `compile(app.py)` 递归比对
  **359 / 359 个代码对象，双向差集 0 → `SAME_SOURCE`**（`docs/11` §3.6、`docs/evidence-10/samesrc.txt`）。
- zip 内无 `.py/.pyc/.pdb/.md/.json/.csv/.xlsx`；唯一命中 “test” 的是 Tcl 标准运行库 `tcltest-2.5.8.tm`。
- zip 内 `使用说明.txt` 与共享目录同名文件的字节一致性：构建产物 zip 内仍是 12,532 B 的打包时快照
  （`4e1827…`），与最终版不同；该差异已在**发布包**中消除（替换为 25,354 B / `3b7dae48…`），
  见第八节与 `docs/13` §3.4。

---

## 三、依赖环境

构建机（Linux 沙箱）：
- Debian trixie，`wine 10.0`（仅 wine64，无 wine32）
- `xvfb` / `xdotool` / `xclip` / `scrot` / `p7zip-full` / `msitools`
- 字体：`fonts-wqy-microhei`（Wine 下中文显示）
- WINEPREFIX 内已安装 **Windows CPython 3.12.10 (amd64)** 到 `C:\Python312`，
  并 `pip install pyinstaller==6.22.3`

运行时（最终用户）：Windows 10 / 11 64 位；无需安装 Python、无需联网、无需 Office。

---

## 四、实际构建命令（2.2.0 修复轮）

```bash
export WINEPREFIX=/home/trae/wineprefix WINEDEBUG=-all DISPLAY=:99
cd /workspace/info-entry-py
wine 'C:\Python312\python.exe' -m PyInstaller --noconfirm --clean --onedir \
  --windowed --name InfoEntry \
  --icon 'Z:\workspace\info-entry-py\assets\app.ico' \
  --add-data 'Z:\workspace\info-entry-py\assets\app.ico;assets' \
  --distpath 'Z:\workspace\info-entry-py\dist3' \
  --workpath 'C:\build17' --specpath 'C:\build17' \
  'Z:\workspace\info-entry-py\app.py'
# 等 PyInstaller 打印 Build complete! 后再继续
mv dist3/InfoEntry/InfoEntry.exe 'dist3/InfoEntry/信息录入系统.exe'
```

zip 用 Python `zipfile` 生成（根目录「信息录入系统」，含 exe + `_internal` + `使用说明.txt`）：

```python
import os, zipfile
root = "dist3/InfoEntry"
with zipfile.ZipFile("信息录入系统_Windows_x64_v2.2.0.zip", "w", zipfile.ZIP_DEFLATED) as z:
    for base, _, files in os.walk(root):
        for f in files:
            p = os.path.join(base, f)
            z.write(p, os.path.join("信息录入系统", os.path.relpath(p, root)))
    z.write("使用说明.txt", "信息录入系统/使用说明.txt")
```

**必须用 `--onedir`**：`--onefile` + Tkinter 在 Wine 下进程存活但窗口不显示（已实测），
所以交付形态是「exe + `_internal` 目录」，双击 exe 运行。
中文目录启动问题已用 8.3 短路径修复（`app.py:28-47`），在 `C:\ie_zip2\信息录入系统_v2.2.0\` 实测通过。

---

## 五、验证记录

| 项目 | 命令/方式 | 结果 |
|---|---|---|
| 语法 | `python3 -m py_compile app.py` | `COMPILE_OK` |
| 交付回归 | `python3 tests/regression.py` | **`OK=84 FAIL=0`**（含公式注入、删除备份、null/[] 恢复、6 万行中途取消） |
| 终检自建用例 | 63 项（A 公式注入 / B 删表 / C 取消 / D 恢复 / E 按钮 / F 导出 / G 旧结论） | **`OK=63 FAIL=0`**（`docs/11` §五） |
| 同源 | 解 CArchive ↔ `compile(app.py)` | **359/359，`SAME_SOURCE`** |
| 产物 | `sha256sum`、`zipfile` 清点 | app.py / exe / zip 三者与 `docs/09/10/11` 一致 |
| Wine 实测 | 真实 exe，`INFOENTRY_DATA_DIR` 隔离 | 12 万行中途停止（64,141 / 55,859，重启一致）；删表两次确认 + 独立备份；`null`/`[]` 恢复并落盘；公式注入导出；导出对话框默认整表/空表禁用；C2 文案复位 |
| 功能回归 | 5000 行三种策略、逐行确认、文件内重复、新建/重命名/删除表、目录迁移含自建表（4 表 112 条）、单实例、3000 显示上限、只读回滚 | 全部通过（`docs/10` 第 3 节） |
| 评审 | 05 → 06 → 07 → 08 → 09 → 10 → 11 | 终检结论：**通过；剩余必改项：无** |

证据索引：`build.log` 末段「2.2.0 修复轮」、`docs/evidence-09/`、`docs/evidence-10/`、
`screenshots/2.2.0/wine/25-37`。

---

## 六、已知限制（2.2.1 处理）

1. **O-01 停止按钮时间窗**：6 万行写入约 1.3 s，人工可能来不及点「停止导入」；
   12 万行可正常中途停止。逐行取消逻辑本身正常，但快机器上小文件「停止」实际不可用。
2. **O-05 错误路径缺按钮**：只读目录写盘失败后，导入窗停在第 3 步，页脚仍为红色「停止导入」，
   没有「关闭/返回」主按钮（数据已正确回滚，点右上角 × 可关闭）。
3. **Wine 下 messagebox 中文**：Win32 messagebox 缺 CJK 字形，显示方块/空白；
   Tk 自绘窗口与红字提示正常。需 Windows 真机复验弹窗文案。
4. **需 Windows 真机烟测**：6 万/12 万行停止命中、messagebox 中文、页脚按钮首击、
   3000 行滚动流畅度、125%/150% 缩放与 1366×768 布局。
5. **xlsx 全文本**：金额列为文本，不能直接求和（公式注入防护的取舍）；需要数值请用 CSV。
6. **导出范围措辞**：搜索筛选生效时「全部 N 条」实为当前筛选结果，不是整表。
7. **导出 CSV 回导**：公式转义用的 `'` 前缀会被当数据保存。
8. **主文件缺失但 `.bak` 可用时不自动恢复**：启动直接新建空库，首次保存会轮转掉 `.bak`。
9. **日志治理**：`error.log` 无轮转/上限；12 万行 xlsx 读取内存约 914 MB（目标台账无影响）。
10. **中文目录极端场景**：极少数关闭 NTFS 8.3 短文件名的机器仍可能启动失败，建议纯英文路径。

完整清单（含 R1-R9 文档债与代码卫生项）见 `技术文档.md` §11 与 `docs/11` §六。

---

## 七、发版检查清单

1. `python3 -m py_compile app.py` 通过；`python3 tests/regression.py` 为 `OK=84 FAIL=0`。
2. 用当前 `app.py` 重打包，等 `Build complete!` 后再生成 zip。
3. 重算并记录 app.py / exe / zip 的 sha256；确认 zip 内 exe 与 `dist3` 一致。
4. 做同源校验（`SAME_SOURCE`，359/359）。
5. 用真实 exe 走：导入三策略 + 逐行确认 + 取消 → 导出 CSV/xlsx → 建表/改名/删表 → 目录迁移 → 重启核对。
6. 同步更新 `使用说明.txt`（并放入 zip）、`技术文档.md`、`docs/13`、本文件；生成新的 zip sha256。
7. zip 内附 `sha256.txt`/文件清单（08 R6-04）：**发布包已用 `SHA256SUMS.txt` 补齐**（见第八节）。

---

## 八、发布包（对外分发用，2026-12-21）

构建产物 zip 内是打包时的《使用说明》快照（12,532 B / `4e1827…`）；对外分发前按 `docs/13` §3.3
方式②消除了差异：**只替换 zip 内文档，不重新编译 exe**。产物如下。

### 8.1 最终发布包

| 项 | 值 |
|---|---|
| 文件名 | `release/信息录入系统_Windows_x64_v2.2.0_发布包.zip` |
| 大小 | 11,477,675 B |
| 条目数 / 解压后 | 953 / 27,367,407 B |
| sha256 | `611f8abecae5fd41df26a8a0a1e631d90b3269932588399b64c3113d8e999002` |
| 凭证 | `release/发布凭证.txt` |

包内结构：`信息录入系统/` 下含 `信息录入系统.exe`、`_internal/`（949 个文件）、
`使用说明.txt`（25,354 B / `3b7dae48…0b22`，最终版）、`技术文档.md`（24,774 B / `2d56deee…2915`）、
`SHA256SUMS.txt`（254 B，exe / 使用说明 / 技术文档 三行）。

### 8.2 与测试时产物的关系

- **exe 与测试时完全一致**：`772392f0b5573f1bc35e76c509f6e0a55ca7b8b512c702f287ee625cbe281681`
  / 2,285,309 B，未重新编译，`docs/10`、`docs/11` 的测试与终检结论继续适用。
- **zip 哈希变化**：`0a535f95…84f7`（构建产物，951 条目）→ `611f8abe…9002`（发布包，953 条目）。
  原因仅为文档层面：使用说明换成最终版（+12,822 B 解压体积）、新增技术文档与 `SHA256SUMS.txt`。
  对外发布、验收、留档一律以 `611f8abe…9002` 为准。

### 8.3 封装与验证记录

封装未解压重打包，而是按原 `ZipInfo` 逐条重写（内容与时间戳沿用原条目，仅重新压缩），保证 exe 与 `_internal` 不被改动：

| 检查 | 命令 | 结果 |
|---|---|---|
| 完整性 | `unzip -t …_发布包.zip` | `No errors detected`（953 条目逐个 OK） |
| 条目差异 | Python `zipfile` 逐条比对新旧包 | 新增 2 项、丢失 0 项、内容变化仅 `使用说明.txt`；exe 与 950 个 `_internal` 条目字节一致 |
| 包内 exe | `sha256sum 信息录入系统/信息录入系统.exe` | `772392f0…1681`（与构建产物一致） |
| 包内自校验 | `cd 信息录入系统 && sha256sum -c SHA256SUMS.txt` | 3 行 `OK` |
| 内容审查 | `unzip -l` 过滤 `.py/.pyc/.pdb/.json/.csv/.xlsx/error.log` | 无命中；唯一 `.md` 为技术文档 |

部署、升级、回滚、备份与排障流程见 `docs/14-部署与上线流程.md`。
