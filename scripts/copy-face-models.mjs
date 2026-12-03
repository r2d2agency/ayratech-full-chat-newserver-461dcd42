// Copia para dist/ os modelos de reconhecimento facial, para o app iOS validar
// o rosto sem internet. Uso: npm run ios:sync
import { cp, mkdir, readdir } from "node:fs/promises";
const from = "node_modules/@vladmandic/face-api/model";
const to = "dist/face-models";
await mkdir(to, { recursive: true });
const wanted = /^(ssd_mobilenetv1|face_landmark_68|face_recognition)_model/;
const files = (await readdir(from)).filter((f) => wanted.test(f));
if (files.length < 6) throw new Error(`Modelos faciais não encontrados em ${from}`);
for (const f of files) await cp(`${from}/${f}`, `${to}/${f}`);
console.log(`Modelos faciais copiados: ${files.length}`);
