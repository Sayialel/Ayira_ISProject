@echo off
rem Keeps new and edited profiles embedded so AI matches use the full
rem semantic score straight away. Leave this window open during a demo.
rem See apps\ai-engine\eval\watch_embeddings.py.
title Ayira embedding watcher
cd /d "%~dp0apps\ai-engine"
.venv\Scripts\python.exe -m eval.watch_embeddings %*
pause
