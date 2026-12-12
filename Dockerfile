# ورّاق — صورة النشر فيها LibreOffice عشان تحويل Word → PDF يحصل على السيرفر
FROM node:20-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=10000

# LibreOffice (تحويل المستندات) + خط عربي واضح للـ PDF
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer \
      libreoffice-core \
      fonts-noto-core \
      fonts-noto-naskh-arabic \
      fonts-dejavu-core \
      ca-certificates \
      curl \
 && rm -rf /var/lib/apt/lists/*

# خط Cairo اللي المستندات بتستخدمه — بنسطّبه في النظام عشان LibreOffice يلاقيه
COPY public/assets/fonts/Cairo-Regular.ttf /usr/share/fonts/truetype/cairo/Cairo-Regular.ttf
COPY public/assets/fonts/Cairo-Bold.ttf /usr/share/fonts/truetype/cairo/Cairo-Bold.ttf
RUN fc-cache -f

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm install --omit=dev
COPY . .

EXPOSE 10000
CMD ["npm", "start"]
