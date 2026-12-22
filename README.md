# My Coloring Book

Take pictures, turn them into coloring pages, and print them as a book.

Everything runs in the browser. Photos are kept on the device and never uploaded.

- `lineart.js` turns a photo into line art (Web Worker)
- `pdf.js` writes the PDF
- `app.js` runs the camera, editor and book

No build step. To run it locally: `python3 -m http.server 8471`, then open http://localhost:8471
(the camera needs localhost or https).
