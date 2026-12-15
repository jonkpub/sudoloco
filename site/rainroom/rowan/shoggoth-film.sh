set -e
node rowan/shoggoth-clip.js
ffmpeg -loglevel error -framerate 24 -i output/shogframes/%04d.jpg -frames:v 288 -c:v libx264 -crf 16 -pix_fmt yuv420p -movflags +faststart -y deliverables/Rowan/Shoggoth.mp4
