# GitHub 레포지토리 설정 스크립트 (Windows PowerShell)

# 1. Git 초기화
git init -b main

# 2. 모든 파일 추가
git add .

# 3. 첫 커밋
git commit -m "chore: initial commit"

# 4. GitHub 레포지토리 생성 (GitHub CLI 필요)
# gh repo create ML --private --source=. --remote=origin --push

# 또는 수동으로:
# 1. GitHub에서 프라이빗 레포지토리 "ML" 생성
# 2. 아래 명령어 실행:
# git remote add origin https://github.com/YOUR_USERNAME/ML.git
# git push -u origin main

Write-Host "Git 초기화 완료!"
Write-Host "다음 단계:"
Write-Host "1. GitHub에서 프라이빗 레포지토리 'ML' 생성"
Write-Host "2. git remote add origin https://github.com/YOUR_USERNAME/ML.git"
Write-Host "3. git push -u origin main"
