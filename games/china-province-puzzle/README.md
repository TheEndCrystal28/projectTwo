# 中国省份拼图

这是一个独立的纯前端地理拼图小游戏，不接入班级积分、登录、服务器接口或其他现有游戏功能。

## 打开方式

直接在浏览器中打开 `index.html`，或将整个目录部署为静态网页即可。

## 地图数据与绘制

- 行政区边界数据：使用本目录中的本地 `maps.json`（省级 GeoJSON）。
- 地图绘制：D3.js 地理投影与 GeoJSON 路径。
- 地图与拼图碎片由同一组 GeoJSON 要素、同一投影生成，避免两套轮廓错位。
- 地图数据从本地 `maps.json` 加载，不再请求 DataV 服务；D3.js 仍通过 CDN 加载。游戏进度与最佳纪录仅保存在当前浏览器中。

## 当前功能

- 34 个省级行政区独立拼图碎片
- 鼠标与触屏拖放、正确位置吸附和目标预览
- 地图缩放、平移、进度计数、计时、暂停、重开、撤销
- 音效开关、本机最佳纪录、阶段完成提示与胜利画面
- 桌面与移动端自适应布局

## 数据说明

本游戏直接读取本目录中的 `maps.json`，无需访问 DataV 地图数据服务。首次打开仍需联网加载 D3.js CDN；省级边界数据适合教育拼图用途，不应作为测绘、导航或法律边界依据。


## 多人竞赛模式

多人模式使用独立的 Python 房间服务器；它不会修改或依赖仓库根目录的 Magic Rewards 服务。

### 启动服务器

在仓库根目录运行：

```bash
python3 games/china-province-puzzle/server.py
```

默认监听 `0.0.0.0:8765`，并同时提供游戏静态文件和房间 API。房间状态保存在服务器内存中；服务器重启后，当前房间会消失。房间在最后一次活动（创建、加入、轮询或提交进度）后 10 分钟自动过期。

- 主持人专门打开 `multiplayer.html`，设置时间并创建房间；该页面只提供建房和主持控制。
- 玩家打开 `index.html`，输入六位房间码和昵称加入；主持人分享的链接也会直接打开 `index.html` 并预填房间码。
- `index.html` 同时保留单人游戏入口；玩家不需要访问 `multiplayer.html`。
- 玩家全部加入后，主持人点击 **Start game**。倒计时从服务器端开始。
- 排行榜按已放置数量排序；完成全部 34 块的玩家会显示服务器记录的完成时间。
- 时间耗尽或所有已加入玩家完成拼图时，比赛结束。

局域网内的其他设备需要使用运行服务器的电脑的局域网 IP，而不是 `localhost`。如需修改监听地址或端口，可设置 `PROVINCE_SERVER_HOST` 和 `PROVINCE_SERVER_PORT` 环境变量。

直接打开 `index.html` 仍然是单人模式；多人模式必须通过上述 Python 服务器访问。

玩家关闭游戏标签页或离开页面时会主动退出房间；如果浏览器未能发送退出请求，服务器会在约 6 秒没有玩家心跳后移除该玩家。刷新多人游戏页面也会退出当前房间并返回主页，玩家需要重新输入房间码加入。


### 公网部署（HTTPS）

要让不同网络、不同地区的玩家都能加入，需要一台有公网 IP 的 Linux VPS 和一个指向它的域名。不要把 Python 的 8765 端口直接暴露到公网；让 Nginx 负责 HTTPS，并把请求转发到本机的 Python 服务。

仓库提供了示例配置：

- `deploy/province-puzzle.service.example`
- `deploy/province-puzzle-nginx.conf.example`

以 Ubuntu/Debian VPS、代码放在 `/opt/projectTwo`、域名为 `puzzle.example.com` 为例：

1. 将域名的 DNS A 记录指向 VPS 公网 IPv4 地址（如有 IPv6，也配置 AAAA 记录），并把仓库部署到 `/opt/projectTwo`。
2. 安装 Nginx 和 Certbot，然后复制 systemd 示例：

   ```bash
   sudo cp /opt/projectTwo/deploy/province-puzzle.service.example /etc/systemd/system/province-puzzle.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now province-puzzle
   ```

3. 将 Nginx 示例复制到 `/etc/nginx/sites-available/province-puzzle`，把 `server_name puzzle.example.com` 改成自己的域名，再启用它：

   ```bash
   sudo ln -s /etc/nginx/sites-available/province-puzzle /etc/nginx/sites-enabled/province-puzzle
   sudo nginx -t
   sudo systemctl reload nginx
   ```

4. 申请并启用 HTTPS 证书：

   ```bash
   sudo certbot --nginx -d puzzle.example.com
   ```

5. 在 VPS 防火墙和云服务安全组中只开放 TCP 80、443；不要开放 8765。systemd 服务只监听 `127.0.0.1:8765`。

主持人访问 `https://puzzle.example.com/games/china-province-puzzle/multiplayer.html` 创建并管理房间。玩家访问 `https://puzzle.example.com/games/china-province-puzzle/index.html` 加入房间或进行单人游戏。每个房间创建者都是该局主持人，只有该房间主持人能开始比赛。

**部署限制：** 当前版本把房间存在单个 Python 进程的内存中，适合单台 VPS、单个服务进程。重启服务会清空房间；多实例负载均衡需要共享存储（例如 Redis），目前尚未实现。10 分钟是无活动超时，不是比赛时长上限；只要房间持续有活动，较长的比赛不会被清除。
