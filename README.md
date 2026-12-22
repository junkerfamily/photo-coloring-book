# My Coloring Book

Take pictures, turn them into coloring pages, and print them as a book.

Everything runs in the browser. Photos are kept on the device and never uploaded.

- `lineart.js` turns a photo into line art (Web Worker)
- `artist.js` is the "Artist" drawing: an AI model that runs on the device (Web Worker), plus cleanup
- `vendor/` holds that model (`contour_fp32.onnx`, contour style of
  [Informative Drawings](https://github.com/carolineec/informative-drawings) by Chan, Durand and Isola, MIT;
  ONNX conversion from huggingface.co/ipsilondev/informative-drawings-onnx) and
  [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.31.1 (MIT) to run it
- `pdf.js` writes the PDF
- `app.js` runs the camera, editor and book

No build step. To run it locally: `python3 -m http.server 8471`, then open http://localhost:8471
(the camera needs localhost or https).
