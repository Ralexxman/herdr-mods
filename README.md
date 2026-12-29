# herdr-mods

Персональные моды и раскладки для [Herdr](https://herdr.dev).

## Состав

- `mods/machine-add-tailscale/` — диалог **Add a machine** с автоматическим списком машин из `tailscale status --json`, поддержкой `tailscale ssh` (`--via`) и `--install`, а также хостами из `~/.ssh/config`. Windows-ПК без пароля: узнаёт имя пользователя из баннера sshd, отправляет свой SSH-ключ через Taildrop и ждёт, пока вход по ключу заработает. Для машин с Tailscale SSH сам подбирает имя пользователя (поле «SSH user», запомненное, первое слово имени хоста, своё), а если политика просит подтверждение (check), открывает страницу входа в браузере и продолжает после неё.
- `mods/tailscale-host/` — диалог **Доступ к этому ПК в Tailscale** (`Share this PC in Tailscale (SSH)`): проверяет Tailscale, OpenSSH Server, Firewall и `hc`, в один клик открывает порт 22 только для подсетей Tailscale (`100.64.0.0/10`), убирает ловушку `Match Group administrators` в `sshd_config`, показывает реквизиты подключения для телефона и добавляет SSH-ключи в `~/.ssh/authorized_keys`.
- `mods/workspace-chrome-tailscale/` — клон `workspace-chrome`, в котором кнопка **Add machine** в нижней части боковой панели открывает `machine-add-tailscale`. На Windows принимает SSH-ключи, присланные через Taildrop в `Downloads` (файлы `herdr-ssh-*.pub` без метки загрузки из интернета).
- `mods/ai-limits/` — кнопка «Лимиты» в правом нижнем углу; при наведении показывает карточку с израсходованными лимитами всех ИИ-подписок:
  - Claude Code: `~/.claude/statusline-last.json`, опрос раз в 15 секунд.
  - OpenCode Go (5 часов, неделя, месяц): `https://opencode.ai/inference/go/v1/usage`, раз в минуту. Токен берётся из входа OpenCode (`/connect`), который лежит в таблице `credential` файла `~/.local/share/opencode/opencode.db`; читается через `python`.
  - Antigravity (5 часов, неделя): `agy usage --json`, раз в 5 минут. Каждые 15 секунд через `python` сверяет вход agy (Windows Credential Manager, `gemini:antigravity-unified`, в старых версиях agy `gemini:antigravity`) с активным профилем aisw; если аккаунты разошлись, вместо цифр пишет об этом. Только Windows.
- `mods/pull-requests/` — панель Pull requests текущего репозитория через `gh`: фильтры, проверки CI, merge, удаление ветки на GitHub.
- `mods/issues/` — панель Issues текущего репозитория через `gh`: спеки с вложенными тикетами, их состояниями и прогрессом (термины — в `GLOSSARY.md`), фильтры, «Mine», закрытие с причиной, reopen, переход к связанному PR.
- `mods/tabs-panels/` — клон штатного `tabs` с кнопками PRs и Issues (появляются, если в `panel-body` раскладки есть блоки `pulls`/`issues`).
- `layouts/main-limits.json` — раскладка окна с `ai-limits`, `workspace-chrome-tailscale`, `tabs-panels` и панелями PRs/Issues.

## Подключение машин друг к другу

Цель: нажать на машину в **Add a machine** и получить её в Herdr без пароля. Как это происходит, зависит от ОС машины, к которой подключаетесь (хоста).

### Хост на Windows

На Windows нет Tailscale SSH, поэтому вход идёт через OpenSSH Server по ключу.

1. На хосте откройте палитру (`ctrl-shift-p`) → **Share this PC in Tailscale (SSH)** и нажмите **Включить**. Появится один запрос UAC. Скрипт `tailscale-host/win-ssh.ps1` сделает следующее:
   - установит и запустит OpenSSH Server (`sshd`, автозапуск);
   - откроет порт 22 только для адресов Tailscale (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`), правило `Herdr Tailscale SSH (TCP-In)`;
   - закомментирует в `%ProgramData%\ssh\sshd_config` блок `Match Group administrators`, чтобы администраторы тоже брали ключи из `~/.ssh/authorized_keys`;
   - добавит строку `Banner` с файлом `%ProgramData%\ssh\herdr-banner.txt`, где записано `herdr-user=<имя пользователя Windows>`. Её sshd показывает до входа, и по ней другой Herdr узнаёт, под каким именем входить.
2. Включите раскладку `main-limits` (`ctrl-shift-l`). Приём ключей работает в `workspace-chrome-tailscale`, поэтому Herdr на хосте должен быть запущен с этой раскладкой. Открывать диалог не нужно.
3. Все пункты в диалоге должны быть зелёными, включая **Автоподключение других Herdr**.

Что происходит при нажатии на такой хост в **Add a machine** на другой машине:

1. Клиент читает `herdr-user=…` из баннера sshd.
2. Если входа по ключу ещё нет, клиент берёт `~/.ssh/id_ed25519.pub` (или `id_ecdsa`, `id_rsa`; если ключей нет, создаёт `id_ed25519` без пароля) и отправляет его через Taildrop файлом `herdr-ssh-<имя клиента>.pub`.
3. Windows кладёт файл в `Downloads`. Herdr на хосте добавляет ключ в `~/.ssh/authorized_keys`, удаляет файл и показывает уведомление.
4. Клиент до минуты ждёт, пока заработает вход по ключу, и выполняет `hc machine add <user>@<host> --install`.

Ключ с телефона добавляется вручную, полем в том же диалоге **Share this PC**.

### Хост на Linux или macOS

Здесь используется Tailscale SSH, ключи не нужны.

1. На хосте откройте **Share this PC in Tailscale (SSH)** и нажмите **Включить** (выполняется `tailscale set --ssh`). Если не хватает прав, выполните в терминале один раз:
   ```sh
   sudo tailscale set --ssh
   ```
2. Клиент сам подбирает имя пользователя на хосте. По очереди пробуются:
   - имя из поля **SSH user** в диалоге **Add a machine**;
   - имя, которое сработало для этой машины раньше (запоминается в shared state Herdr как `tailscale.sshUser.<имя машины>`);
   - первое слово имени хоста (`alice-laptop` → `alice`);
   - имя пользователя на клиенте.

   `root` не пробуется. Если ни одно имя не подошло, впишите нужное в **SSH user** и нажмите на машину ещё раз.
3. Найденное имя используется в `hc machine add --via "tailscale ssh <user>@<host>" --install`.

### Политика Tailscale: check или accept

Правило `ssh` в политике сети (Tailscale admin → Access controls) по умолчанию имеет `"action": "check"`. Тогда при подключении Tailscale просит подтвердить вход в браузере. **Add a machine** сам открывает эту страницу и после подтверждения продолжает (ждёт до 7 минут). Подтверждение действует ограниченное время (по умолчанию 12 часов). После этого переподключение `hc` снова попросит войти (`hc machine login`).

Чтобы подтверждать не приходилось, замените в правиле для своих устройств `check` на `accept`:

```json
"ssh": [
  {
    "action": "accept",
    "src": ["autogroup:member"],
    "dst": ["autogroup:self"],
    "users": ["autogroup:nonroot"]
  }
]
```

### Клиент на Linux

На Linux `tailscaled` работает от root, и без прав operator обычный пользователь не может отправлять файлы через Taildrop. Это нужно для подключения к Windows-хосту. Если **Add a machine** сообщит, что Tailscale не дал отправить ключ, выполните один раз:

```sh
sudo tailscale set --operator=$USER
```

### Безопасность

- Порт 22 на Windows-хосте открыт только для адресов Tailscale. Баннер с именем пользователя видят только устройства вашей сети.
- Taildrop принимает файлы только от устройств того же владельца сети.
- В `Downloads` попадают и обычные загрузки из браузера. Поэтому файл `herdr-ssh-*.pub` с меткой «скачано из интернета» (`Zone.Identifier`) не принимается. Имя отправителя ограничено символами `A-Z a-z 0-9 . _ -`.
- Отключить доступ можно кнопкой **Выключить** в **Share this PC**: правило firewall удаляется, `sshd` останавливается и его автозапуск отключается. Ключи из `~/.ssh/authorized_keys` при этом не удаляются, их можно убрать вручную.

### Если не получается

- **sshd просит пароль.** Скорее всего, указано не то имя пользователя: в журнале `OpenSSH/Operational` будет `Invalid user`. Проверьте, что на хосте все пункты зелёные, и нажмите на машину ещё раз.
- **«… не принял ключ за минуту».** На Windows-хосте не запущен Herdr или выбрана другая раскладка, не `main-limits`.
- **«Tailscale не пускает … ни под одним из имён».** Впишите имя пользователя на хосте в **SSH user**.

## Установка на другом компьютере

Скопируйте нужные папки из `mods/` в `~/.config/herdr-app/mods/` (на Windows — `%USERPROFILE%\.config\herdr-app\mods\`), а при необходимости и `layouts/main-limits.json` в `~/.config/herdr-app/layouts/`.

### Только окно Tailscale (минимальный вариант)

1. Скопируйте `mods/machine-add-tailscale/` в `~/.config/herdr-app/mods/machine-add-tailscale/`.
2. Проверьте мод:
   ```sh
   herdr-app check ~/.config/herdr-app/mods/machine-add-tailscale
   ```
3. Открывайте через палитру команд (`ctrl-shift-p` → **Add a machine (Tailscale)**) или назначьте горячую клавишу в `keys.json` (`"mod.open:machine-add-tailscale"`).

### Полный комплект (с кнопкой в сайдбаре и панелью лимитов)

1. Скопируйте все папки из `mods/` в `~/.config/herdr-app/mods/` и `layouts/main-limits.json` в `~/.config/herdr-app/layouts/`.
2. Проверьте моды:
   ```sh
   herdr-app check ~/.config/herdr-app/mods/machine-add-tailscale
   herdr-app check ~/.config/herdr-app/mods/workspace-chrome-tailscale
   herdr-app check ~/.config/herdr-app/mods/ai-limits
   ```
3. Переключите раскладку на `main-limits` (`ctrl-shift-l`).
