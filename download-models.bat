@echo off
rem Downloads only the missing model files into public\models
cd /d "%~dp0"
set "DIR=public/models/onnx-community/embeddinggemma-2-ONNX"
set "URL=https://huggingface.co/onnx-community/embeddinggemma-2-ONNX/resolve/main"
set "ZOO=https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models"
for %%f in (config.json config_sentence_transformers.json preprocessor_config.json processor_config.json tokenizer.json tokenizer_config.json chat_template.jinja onnx/model_q4.onnx onnx/model_q4.onnx_data onnx/vision_encoder_q4.onnx onnx/vision_encoder_q4.onnx_data) do call :get "%DIR%/%%f" "%URL%/%%f" || exit /b 1
call :get "public/models/faces/yunet.onnx" "%ZOO%/face_detection_yunet/face_detection_yunet_2023mar.onnx" || exit /b 1
call :get "public/models/faces/sface.onnx" "%ZOO%/face_recognition_sface/face_recognition_sface_2021dec.onnx" || exit /b 1
exit /b 0

:get
set "FILE=%~1"
set "FILE=%FILE:/=\%"
if exist "%FILE%" exit /b 0
echo Downloading %FILE%
rem .part first: an interrupted download is never mistaken for a ready file
curl.exe -L --fail --retry 3 -C - --create-dirs -o "%FILE%.part" "%~2" || exit /b 1
move /y "%FILE%.part" "%FILE%" >nul || exit /b 1
exit /b 0
