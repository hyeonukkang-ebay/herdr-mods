# herdr-mods

팀에서 쓰는 [herdr](https://herdr.dev) mod 모음입니다. mod 하나가 `mods/<이름>/` 폴더 하나이고, 설치와 업데이트는 `install.sh` 하나로 합니다.

| mod | 설명 |
|---|---|
| [`vdi-fs`](mods/vdi-fs/README.md) | VDI 소스를 읽기 전용으로 보는 트리·diff·검색·아웃라인 뷰어 (`Cmd+Shift+H`) |

## 설치와 업데이트 (사용자)
```bash
git clone https://github.com/hyeonukkang-ebay/herdr-mods.git ~/herdr-mods   # 저장소는 private이라 접근 권한이 필요합니다
cd ~/herdr-mods
./install.sh list                # 어떤 mod가 있고 무엇이 설치돼 있는지
./install.sh install vdi-fs      # 설치 (mod 파일 복사, keys.json에 넣을 키 안내)
```
설치 후 `keys.json`에 안내된 키(`"cmd-shift-h": "mod.open:vdi-fs",`)를 넣고 vdi-fs를 열면 **설정 화면이 자동으로 열립니다**. 서버 URL, 토큰, 볼 폴더(서버에서 골라 담거나 경로 입력)를 거기서 입력합니다. 토큰은 macOS Keychain에만 저장되고 파일에는 남지 않습니다.

새 버전이 나오면:
```bash
cd ~/herdr-mods && ./install.sh update
```
`git pull` 후 버전이 바뀐 mod만 다시 설치하고, 그 버전의 변경 내용(CHANGELOG)을 보여 줍니다. 설정(`vdi-fs.json`)과 Keychain 토큰은 건드리지 않습니다. 제거는 `./install.sh uninstall vdi-fs`입니다.

- 이 스크립트가 설치한 mod에는 `.herdr-mods` 표시가 남아서, `update`는 표시가 있는 mod만 갱신합니다. herdr 기본 mod나 직접 만든 같은 이름의 mod는 `install`이 물어본 뒤 `backups/`로 옮기고 교체합니다(`-y`로 생략).
- macOS 전용입니다(토큰을 Keychain에 두기 때문). 환경은 `HERDR_APP_HOME`으로 바꿀 수 있습니다(기본 `~/.config/herdr-app`).

## 단축키
**단축키는 mod와 함께 설치되지 않습니다.** `install.sh`는 mod 파일만 복사하므로, 키는 각자 `~/.config/herdr-app/keys.json`에 직접 추가해야 합니다. 같은 mod를 설치해도 `keys.json`이 다르면 키가 다릅니다.

1. `keys.json`의 키 목록에 한 줄을 추가합니다. 이미 쓰는 키와 겹치지 않는 키를 고르세요(아래는 vdi-fs 기본 제안).
   ```json
   "cmd-shift-h": "mod.open:vdi-fs",
   ```
2. 저장 후 키를 누르면 floating 창이 열리고, 다시 누르면 닫힙니다(toggle).
3. 키 없이 열려면 `herdr-app do mod.open:vdi-fs`, 오른쪽 pane으로 고정하려면 `herdr-app do pane.split --direction right --mod vdi-fs`를 씁니다. 창 헤더의 `⇥`도 같은 동작입니다.

### vdi-fs 창 안의 키
| 키 | 동작 |
|---|---|
| `↑` `↓` | Files 트리 이동 |
| `→` `←` | 폴더 열기·닫기 |
| `Enter` | 파일 열기, 폴더 토글 (필터 박스에서는 첫 결과 열기) |
| `Alt+←` `Alt+→` | 파일 팝업에서 이전·다음 파일 |
| `Shift+Enter` | 파일 검색에서 이전 일치로 이동 |

그 밖의 화면 사용법은 [`mods/vdi-fs/README.md`](mods/vdi-fs/README.md)의 *Use* 절을 보세요. herdr 앱 기본 단축키는 `⌘/`(도움말)에서 볼 수 있습니다.

## 새 버전 배포 (관리자)
1. `mods/<mod>/` 코드를 고치고, `mods/<mod>/CHANGELOG.md`의 `## Unreleased` 아래에 변경 내용을 씁니다.
2. 배포:
   ```bash
   ./scripts/release.sh vdi-fs patch    # 또는 minor / major
   ```
   테스트 실행 → `mod.json` 버전 올림 → CHANGELOG의 Unreleased를 새 버전 제목으로 바꿈 → 커밋 → 태그 `vdi-fs-vX.Y.Z` → push 순서로 진행합니다. 확인 질문을 건너뛰려면 `-y`를 붙입니다.
3. 팀원은 `./install.sh update`만 하면 됩니다.

버전은 `mods/<mod>/mod.json`의 `version`이 정본입니다. 직접 올리지 말고 `release.sh`를 쓰세요(올리지 않고 push하면 팀원의 `update`가 그 변경을 가져가지 않습니다).

## 새 mod 추가
```
mods/<이름>/
  mod.json         # 필수. "version" 포함 (herdr가 읽음)
  main.js …        # herdr에 설치되는 파일
  setup.sh         # 선택. 복사 후 실행. 반복 실행해도 안전해야 함 (설정·비밀값 묻기). APP=herdr-app 홈이 export됨
  teardown.sh      # 선택. uninstall 때 실행
  CHANGELOG.md     # release.sh가 필요로 함 ("## Unreleased" 제목 포함)
  test/run.sh      # 선택. `npm test`가 모든 mod의 test/run.sh를 실행
```
`setup.sh`, `teardown.sh`, `CHANGELOG.md`, `test/`는 herdr에 설치되지 않습니다. 코드에 비밀값(토큰·URL·사내 경로 규칙)을 넣지 마세요. 설정은 `~/.config/herdr-app/<mod>.json`, 비밀값은 Keychain에 둡니다.

## 개발
```bash
npm test                                         # 모든 mod의 테스트 (VDI 불필요)
herdr-app check ~/.config/herdr-app/mods/<mod>   # herdr 로드·렌더 검사
```
`gpui-kit.d.ts`, `jsconfig.json`은 herdr가 만들어 주므로 저장소에 넣지 않습니다.
