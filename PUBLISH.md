# 发布到 DSH 插件市场（无需本地 Git，全网页操作）

DSH 插件市场是「索引制」：市场不审核插件，只读一个 JSON 索引文件。
你的插件通过 Git 地址安装，模型通过 GitHub Release 分发。
**本机没装 Git 也没关系**，下面全程用 GitHub 网页完成，只需要你注册一个 GitHub 账号。

## 文件都在哪

- **要上传到仓库的文件**：`publish/dsh-aigc-checker/` 目录（已排除 390MB 模型和 node_modules）
- **要上传到 Release 的文件**：`_aigc/release-assets/` 目录（model.onnx / model.onnx.data / vocab.txt / LICENSE.apache-2.0.txt）
- **两个一键脚本**：`_aigc/publish-tools/`（fix-username.ps1、fix-sha.ps1）

---

## 第 0 步：注册 GitHub 并替换用户名

1. 注册 GitHub 账号，记住用户名（如 `zhangsan`）。
2. 跑脚本（把「你的用户名」换成真名）：

   ```powershell
   pwsh -File _aigc\publish-tools\fix-username.ps1 -UserName "你的用户名"
   ```

   它会替换发布目录所有文件里的 `zry-2008` 占位符（README、下载地址、
   索引文件一次到位）。

## 第 1 步：建仓库并上传代码

1. GitHub 右上角 `+` → New repository：
   - Repository name 填 `dsh-aigc-checker`（**必须这个名字**，占位符替换后的链接都按它拼）
   - 选 **Public**
   - 其余（README/gitignore）都不要勾选
2. 进入空仓库页 → `Add file` → `Upload files`：
   把 `publish/dsh-aigc-checker/` 目录里的**全部文件和子目录**拖进去（约 16 个文件 +
   locale/、docs/ 两个文件夹；里面没有大文件，拖完即传）。
3. 页面下方填提交说明（随便写，如 "v1.0.0"），点 `Commit changes`。

## 第 2 步：复制 commit SHA 并回填索引

1. 仓库页 → 点右上角时钟图标的 **Commits**（提交历史）。
2. 最新一条提交旁边有一串字母数字（点开详情页可看到完整 40 位），
   点复制按钮复制 **完整 40 位 SHA**。
3. 跑脚本回填索引：

   ```powershell
   pwsh -File _aigc\publish-tools\fix-sha.ps1 -Sha "粘贴40位SHA"
   ```

4. 回仓库页 → `Add file` → `Upload files`，只把更新后的
   `publish/dsh-aigc-checker/market-index.json` 再拖上去一次（会覆盖旧文件），提交。

> 为什么分两次上传：索引里的 commit 必须指向「含最终代码」的那次提交，
> 而索引文件本身是在知道 SHA 之后才填好的，所以它自己的更新是第二次提交。

## 第 3 步：上传模型到 Release

1. 仓库页右侧 **Releases** → **Create a new release**。
2. `Choose a tag` 输入 `v1.0.0`（就填这个，下载地址按它拼）。
3. 标题随意，把 `_aigc/release-assets/` 里的 4 个文件全部拖进附件区：

   ```
   model.onnx            （约 108 KB）
   model.onnx.data       （约 390 MB，上传要几分钟，正常）
   vocab.txt             （约 110 KB）
   LICENSE.apache-2.0.txt
   ```

4. 点 **Publish release**。

## 第 4 步：开 Pages 托管索引

1. 仓库 Settings → 左侧 **Pages**。
2. **Source** 选 `Deploy from a branch`，分支选 `main`，目录选 `/ (root)`，Save。
3. 等一两分钟，浏览器打开：

   ```
   https://<你的用户名>.github.io/dsh-aigc-checker/market-index.json
   ```

   能打开且是一段 JSON 即成功；顺便确认图标：
   `https://<你的用户名>.github.io/dsh-aigc-checker/icon.svg`

## 第 5 步：在 DSH 里加入索引

1. DSH 设置里找到插件市场相关的「自定义插件索引」配置，加入：

   ```
   https://<你的用户名>.github.io/dsh-aigc-checker/market-index.json
   ```

   （该功能默认未启用，需要先启用 experimental/plugin-market-bundle 组合包；
   入口以你的 DSH 版本界面为准。）
2. 打开插件市场/发现区，搜「AI 文风检测」，安装。
3. 安装后打开面板，首次模型检测会提示「下载模型（约 390 MB）」，点一下，
   完成后完全离线可用；十项统计引擎不需要下载。

---

## 发布后：别人安装会发生什么

- 安装时 DSH 按索引里的 Git 地址拉取指定 commit 的代码，并自动安装
  onnxruntime-node 依赖。
- 面板首次运行时模型缺失，自动提示下载；下载走 Release 直链，落盘到用户
  自己的 `~/.dsh/aigc-checker/models/zhv3/`，不污染插件目录。
- host 侧自动拉起本地推理服务（127.0.0.1:8899）：优先用 DSH 自带 node，
  找不到就用 DSH 主程序本身当 node 用（Electron-as-node），实在不行才找
  系统 PATH 的 node——任何装 DSH 的机器都能跑。

## 更新代码后的再发布

1. 改动源码（在工作区 `aigc-plugin/` 开发目录）并测好。
2. 把改动的文件复制到 `publish/dsh-aigc-checker/`，注意：
   - `cordis.patch.yml` 保持 `name: 'dsh-aigc-checker'`（发布名）
   - 再次确认没有 `zry-2008` 残留
3. 网页上传覆盖改动的文件 → 得到新 SHA → 重跑 `fix-sha.ps1` 上传 index →
   在 index 的 `versions` 数组里加一条新 version（或改版本号）。
4. Release 新建 tag（如 `v1.0.1`），重传模型文件（若模型没变可不传），
   并把 `model_server.cjs` 的 `DEFAULT_DOWNLOAD_BASE` 换成新 tag 后重新上传代码。

## 常见问题

- **上传 390MB 超时/失败**：GitHub Release 单文件上限 2GB，网络慢就重试；
  浏览器断点续传不可用，一次拖一个文件更稳。
- **market-index.json 打不开**：确认 Pages 已开、分支选 main、文件在仓库根目录。
- **安装报错**：确认索引里 commit SHA 与代码提交一致（改过代码就要更新）。
- **想不依赖 GitHub 发模型**：`AIGC_DOWNLOAD_BASE` 环境变量可指向任意
  HTTP(S) 目录，只要里面放那三个文件。
- **许可证**：插件代码 MIT；模型权重 Apache-2.0（版权归原作者
  YuchuanTian），Release 里必须挂 LICENSE.apache-2.0.txt，仓库里
  THIRD_PARTY_NOTICES.md 已写明出处。
