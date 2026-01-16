#!/bin/bash
# GitHub 레포지토리 설정 스크립트

# 1. Git 초기화
git init -b main

# 2. 모든 파일 추가
git add .

# 3. 첫 커밋
git commit -m "chore: initial commit"

echo "Git 초기화 완료!"
echo "다음 단계:"
echo "1. GitHub에서 프라이빗 레포지토리 'ML' 생성"
echo "2. git remote add origin https://github.com/YOUR_USERNAME/ML.git"
echo "3. git push -u origin main"
