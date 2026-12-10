A basic webpage where PDFs, images, and viewable project files (`.txt`, `.cs`, `.cpp`) can be uploaded and viewed.

After uploading, the viewing page displays files in an organized grid with previews in a protected view. The browser UI blocks screenshots, copying, downloads, and text selection. If a userscript or bypass is detected, access is disabled and the page redirects immediately.

## Run locally

- `npm run dev` starts the Vite app on port 3000 and the share API on port 3001.
- `npm run build` creates the production frontend in `dist`.
- `npm start` serves the production app and share API on port 3000.

Use **Generate Link** on a file card to store the file on the server and create a share URL containing a random, opaque token rather than the filename or file contents. Anyone with the link can view the file. Shared files are stored under `.data/shares` by default and remain there until removed from the server; set `SHARE_STORAGE_DIR` to use another storage location. The server limits shared files to 25 MB.

For links to work for other people, host the production app and API at a publicly reachable origin. A local `localhost` link is only reachable on the machine running the app.
