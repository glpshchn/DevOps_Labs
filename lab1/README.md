# Лабораторная работа № 1. Nginx перед доской опозданий «Опять!»

**Облачные технологии · 16 декабря 2026 года**

[Репозиторий](https://github.com/glpshchn/DevOps_Labs) · [Docker Compose](../compose.yaml) · [Конфигурация Nginx](../nginx/nginx.conf) · [Обработчик API](../backend/board.js)

## 1. Цель и результат

В [нулевой работе](../lab0/README.md) один процесс Node.js отдавал и страницу, и данные. В этой работе я перенёс раздачу файлов в Nginx и запустил две копии API. Цель эксперимента — выяснить, что останется доступно при остановке каждой копии и при отказе обеих.

| Состояние | Ответы A | Ответы B | Результат проверки |
|---|---:|---:|---|
| Оба работают | 5 | 5 | В десяти запросах экземпляры чередовались |
| A остановлен | 0 | 10 | Все запросы обработал B |
| B остановлен | 10 | 0 | Все запросы обработал A |
| Оба остановлены | 0 | 0 | Главная страница вернула 200, API вернул 504 |
| После запуска | 4 | 2 | На шесть запросов ответили оба экземпляра |

## 2. Архитектура

```mermaid
flowchart TD
    C["Клиент"] -->|"HTTP 80 или HTTPS 443"| N["Nginx"]
    N -->|"Статика"| F["HTML, CSS, JS"]
    N -->|"/api"| A["Node.js A · api:8000"]
    N -->|"/api"| B["Node.js B · spare:8001"]
    A --> D["PostgreSQL · db:5432"]
    B --> D
```

На компьютере опубликованы только порты Nginx на 127.0.0.1. В сети `front` Nginx обращается к двум экземплярам API. Через сеть `data` они работают с одной базой. Идентификатор экземпляра виден в заголовке `X-Instance-ID` и поле `instance` ответа на `GET /api/health`. Обработчик проверяет соединение с базой через `SELECT 1`.

## 3. Подготовка стенда

Все команды выполнял из корня проекта в Warp на macOS. Проверил версии Docker 29.4.0, Docker Compose 5.1.2 и OpenSSL 3.6.4. Для разбора JSON использовал jq.

```bash
docker --version
docker compose version
openssl version
docker ps
```

![Рис. 1. Версии инструментов и контейнеры до эксперимента](terminal/environment.png)

Перед повторным запуском остановил старый стенд командой `docker compose down` и проверил список через `docker ps`. Контейнеры отдельного проекта lab0 остались запущены. Том PostgreSQL сохранился. Для первого запуска на новой машине нужен пароль базы в корневом файле `.env`. Существующий пароль сохраняем.

```bash
test -s .env || (umask 077 && echo "POSTGRES_PASSWORD=$(openssl rand -hex 20)" > .env)
```

### Сертификат для двух доменов

```bash
mkdir -p .local/keys
openssl req -x509 -newkey rsa:2048 -noenc -days 90 \
  -subj "/CN=board.test" \
  -addext "subjectAltName=DNS:board.test,DNS:info.test" \
  -keyout .local/keys/site.key -out .local/keys/site.crt
openssl x509 -in .local/keys/site.crt -noout -subject -issuer -dates -ext subjectAltName
ls -la .local/keys/
```

В поле Subject Alternative Name присутствуют оба имени. Сертификат самоподписанный, срок действия — с 16 декабря 2026 года по 16 марта 2027 года.

![Рис. 2. Генерация ключа и проверка сертификата](terminal/tls.png)

### Доступ к административной странице

```bash
(umask 077; openssl rand -hex 12 > .local/password)
printf 'admin:%s\n' "$(openssl passwd -apr1 -stdin < .local/password)" > .local/keys/htpasswd
chmod 644 .local/keys/htpasswd
cut -d ':' -f1 .local/keys/htpasswd
ls -l .local/keys/htpasswd
```

Nginx читает имя пользователя и хеш из `/keys/htpasswd`. Пароль для проверки хранится отдельно. Файлы `.local/` и `.env` исключены из Git.

![Рис. 3. Подготовка учётной записи admin](terminal/auth-setup.png)

## 4. Конфигурация Nginx

В группе `board_api` у серверов одинаковый вес. Даже с именем `spare` экземпляр B участвует в обычном распределении запросов. При одной неудачной попытке Nginx временно исключает недоступный сервер на три секунды. Для подключения к серверу выделена одна секунда.

![Рис. 4. Группа upstream, зона ограничения запросов и сертификат](terminal/upstream.png)

На порту 80 оба домена получают перенаправление на HTTPS с сохранением пути и параметров. На порту 443 блок для `info.test` обслуживает только корневой адрес. Для `board.test` Nginx читает файлы из `root`, а запросы к API передаёт группе через `proxy_pass`. При ошибке подключения или тайм-ауте `proxy_next_upstream` позволяет повторить GET на другом экземпляре.

![Рис. 5. Виртуальные хосты, маршруты и обработка ошибок](terminal/hosts.png)

<details>
<summary>Полный текст nginx.conf</summary>

```nginx
events { worker_connections 1024; }
http {
  include /etc/nginx/mime.types;
  charset utf-8;
  server_tokens off;
  limit_req_zone $binary_remote_addr zone=board:10m rate=10r/s;
  upstream board_api {
    server api:8000 max_fails=1 fail_timeout=3s;
    server spare:8001 max_fails=1 fail_timeout=3s;
  }
  ssl_certificate /keys/site.crt;
  ssl_certificate_key /keys/site.key;
  server {
    listen 80 default_server;
    listen 443 ssl default_server;
    server_name _;
    return 404;
  }
  server {
    listen 80;
    server_name board.test info.test;
    return 301 https://$host$request_uri;
  }
  server {
    listen 443 ssl;
    server_name info.test;
    location = / { default_type text/plain; return 200 'Info only'; }
    location / { return 404; }
  }
  server {
    listen 443 ssl;
    server_name board.test;
    root /usr/share/nginx/html;
    error_page 404 /404.html;
    location = /404.html { internal; }
    location /docs/ { alias /srv/docs/; }
    location = /admin {
      auth_basic "Board";
      auth_basic_user_file /keys/htpasswd;
      alias /srv/admin.html;
    }
    location ~ ^/api(/|$) {
      limit_req zone=board burst=8 nodelay;
      limit_req_status 429;
      proxy_pass http://board_api;
      proxy_set_header Host $host;
      proxy_next_upstream error timeout http_502 http_503 http_504;
      proxy_connect_timeout 1s;
    }
    location / { try_files $uri $uri/ =404; }
  }
}
```

</details>

## 5. Сборка и запуск

```bash
docker compose build api
docker compose up -d --wait
docker compose ps
docker compose exec web nginx -t
```

Оба бэкенда используют образ `oops-board:local`. Все четыре контейнера получили статус `healthy`. Nginx подтвердил корректность конфигурации сообщениями `syntax is ok` и `test is successful`.

![Рис. 6. Сборка, запуск и проверка синтаксиса](terminal/launch.png)

## 6. HTTP и HTTPS

```bash
curl -I --resolve board.test:80:127.0.0.1 http://board.test
curl -I --resolve info.test:80:127.0.0.1 http://info.test
curl -kI --resolve board.test:443:127.0.0.1 https://board.test
```

Параметр `--resolve` направляет запрос на локальный адрес без изменения файла hosts. Флаг `-k` отключает проверку сертификата в этих локальных запросах. Для каждого домена Nginx вернул 301 и адрес того же домена с HTTPS в заголовке `Location`. Запрос заголовков главной страницы по HTTPS вернул 200.

![Рис. 7. Два перенаправления и ответ по HTTPS](terminal/redirect.png)

## 7. Балансировка и отказоустойчивость

### Оба экземпляра запущены

```bash
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/api/health
for i in {1..10}; do
  curl -ksS --resolve board.test:443:127.0.0.1 https://board.test/api/health | jq -r '.instance'
  sleep 0.2
done
```

На отдельный запрос ответил A. В следующей серии получил `B A B A B A B A B A`. На каждый экземпляр пришлось ровно пять запросов. Такой порядок соответствует алгоритму Round Robin.

![Рис. 8. Заголовок ответа и серия из десяти запросов](terminal/balance.png)

### Остановка A

```bash
docker compose stop api
docker compose ps -a
```

Повторил цикл из десяти запросов и проверил страницу командой `curl -kI --resolve board.test:443:127.0.0.1 https://board.test`. У A появился статус `Exited (0)`. Все десять ответов пришли от B, главная страница вернула 200.

![Рис. 9. Работает только B](terminal/only-b.png)

### Остановка B

```bash
docker compose start api
docker compose ps
docker compose stop spare
docker compose ps -a
```

После запуска A остановил B и повторил те же проверки. На этот раз все десять ответов пришли от A. Главная страница снова вернула 200.

![Рис. 10. Работает только A](terminal/only-a.png)

### Остановка обоих экземпляров

```bash
docker compose stop api
docker compose ps -a
curl -kI --resolve board.test:443:127.0.0.1 https://board.test
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/api/health
```

Оба процесса Node.js остановлены. Nginx и PostgreSQL по-прежнему имеют статус `healthy`. Запрос к корню сайта вернул 200, поскольку HTML хранится у Nginx. Запрос к API завершился через 2,07 секунды с кодом **504 Gateway Time-out**. Получить данные через API в этот момент нельзя.

![Рис. 11. Главная страница доступна, API не отвечает](terminal/offline.png)

### Восстановление

```bash
docker compose start api spare
docker compose ps
for i in {1..6}; do
  curl -ksS --resolve board.test:443:127.0.0.1 https://board.test/api/health | jq -r '.instance'
  sleep 0.2
done
```

При проверке контейнеров B ещё имел статус `health: starting`. В серии получил `A A B A B A`. Оба экземпляра снова принимали запросы без перезапуска Nginx.

![Рис. 12. Возвращение обоих экземпляров в работу](terminal/recovery.png)

## 8. Проверки маршрутов и доступа

### Документация через alias

```bash
ls -la nginx/docs/
cat nginx/docs/index.html
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/docs/
```

Каталог `nginx/docs` подключён в контейнер как `/srv/docs/`. Директива `alias` связывает его с адресом `/docs/`. Ответ 200 содержит тот же HTML с заголовком Board guide, что и исходный файл. Размер совпал — 48 байт.

![Рис. 13. Сравнение файла и ответа Nginx](terminal/docs.png)

### Basic Auth

```bash
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/admin
curl -ki --resolve board.test:443:127.0.0.1 -u admin:wrongpassword https://board.test/admin
curl -ki --resolve board.test:443:127.0.0.1 -u "admin:$(cat .local/password)" https://board.test/admin
```

Без учётных данных и с неверным паролем Nginx вернул 401 и заголовок `WWW-Authenticate: Basic realm="Board"`. С верным паролем получил 200 и содержимое `<h1>Board admin</h1>`. В этом ответе тип содержимого — `text/plain`, поэтому браузер может показать сами теги.

![Рис. 14. Два отказа и успешный вход](terminal/auth.png)

### Виртуальные хосты

```bash
curl -ki --resolve info.test:443:127.0.0.1 https://info.test/
curl -ki --resolve info.test:443:127.0.0.1 https://info.test/api
curl -ki --resolve unknown.test:443:127.0.0.1 https://unknown.test/
```

На одном IP-адресе корень `info.test` вернул 200 и текст `Info only`. Путь `/api` на этом домене вернул 404. Запрос к неизвестному имени попал в блок `default_server` и тоже получил 404.

![Рис. 15. Ответы дополнительного и неизвестного доменов](terminal/domains.png)

### Своя страница ошибки

```bash
cat web/404.html
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/abracadabra
```

Для отсутствующего пути на основном домене Nginx сохранил код 404 и выдал содержимое `web/404.html` с текстом «Эта отмазка не прошла» и ссылкой на доску.

![Рис. 16. Сравнение страницы ошибки с исходным HTML](terminal/error.png)

## 9. Ограничение частоты запросов

Для путей API задана средняя скорость 10 запросов в секунду с одного IP. Параметр `burst=8` позволяет принять до восьми дополнительных запросов сверх текущего лимита, а `nodelay` пропускает их без ожидания.

```bash
for i in {1..60}; do
  curl -ks --resolve board.test:443:127.0.0.1 \
    -o /dev/null -w "%{http_code}\n" https://board.test/api/health &
done | sort | uniq -c
sleep 3
curl -ki --resolve board.test:443:127.0.0.1 https://board.test/api/health
```

| Ответ | Количество | Доля |
|---|---:|---:|
| 200 OK | 9 | 15% |
| 429 Too Many Requests | 51 | 85% |
| Всего | 60 | 100% |

Все 60 запросов отправлены параллельно. В этом запуске Nginx пропустил первый запрос и ещё восемь в пределах допустимого всплеска. При другой скорости поступления запросов соотношение может измениться. Через три секунды отдельный запрос вернул 200, `ok=true` и идентификатор A.

![Рис. 17. Подсчёт кодов ответа и контрольный запрос после паузы](terminal/limit.png)

## 10. Вывод

При остановке любого одного экземпляра оставшийся обработал все десять проверочных запросов. При остановке обоих Nginx продолжил отдавать HTML, а API вернул 504. Поэтому для проверки работоспособности доски важно запрашивать и главную страницу, и `/api/health`. У двух экземпляров остаются общие зависимости — один Nginx и одна база PostgreSQL. Их отказ в этом эксперименте не проверялся.
