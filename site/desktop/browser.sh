#!/bin/sh
printf '$ links sudolo.co\n'
links -dump -width 36 http://sudolo.co/ | sed -n '1,22p'
exec links http://sudolo.co/
