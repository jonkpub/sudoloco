// SudoLoco's Linux demo desktop. Xvfb owns the screen and TWM manages clients.
// The browser sends input via a PTY and receives only the Linux framebuffer.
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/extensions/XTest.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <termios.h>
#include <unistd.h>
#define W 640
#define H 480
static Display *d;
static Window root, bar, setup, toast;
static GC gc;
static XFontStruct *normal, *big;
static char qr[8192], phase[32] = "install", notice[100];
static int n, ttl;
static void rect(Window w, int x, int y, int a, int b, long c) {
  XSetForeground(d, gc, c);
  XFillRectangle(d, w, gc, x, y, a, b);
}
static void label(Window w, int x, int y, char *s, long c, XFontStruct *font) {
  XSetForeground(d, gc, c);
  XSetFont(d, gc, font->fid);
  XDrawString(d, w, gc, x, y, s, strlen(s));
}
static void paint() {
  rect(bar, 0, 0, W, 40, 0x12181e);
  label(bar, 16, 26, "SudoLoco", 0xffca81, big);
  label(bar, 154, 26, ">_ Terminal", 0xf3ead7, normal);
  label(bar, 310, 26, "Clock", 0xf3ead7, normal);
  label(bar, 425, 26, "Alpine  /  Unkernel", 0x87daca, normal);
  rect(setup, 0, 0, 500, 330, 0x181c23);
  int pair = !strcmp(phase, "pair"), ok = !strcmp(phase, "linked"),
      pending = !strcmp(phase, "pending");
  label(setup, 26, 42, "SUDOLOCO   /   SETUP", 0xffc477, normal);
  label(setup, 26, 86,
        pair      ? "Pair your phone"
        : ok      ? "Phone connected"
        : pending ? "Check your phone"
                  : "Installing SudoLoco...",
        0xfff9ef, big);
  if (pair && n > 0) {
    rect(setup, 0, 0, 304, 344, 0xfaf7ee);
    int s = 280 / (n + 8), size = s * (n + 8), left = (304 - size) / 2,
        top = 181 - size / 2;
    label(setup, 12, 24,
          n < 40 ? "sudolo.co  /  Open in Safari"
                 : "SudoLoco  /  Scan iroh link",
          0x13161c, normal);
    rect(setup, left, top, size, size, 0xffffff);
    for (int i = 0; i < n * n; i++)
      if (qr[i] == '1')
        rect(setup, left + (4 + i % n) * s, top + (4 + i / n) * s, s, s,
             0x080809);
    label(setup, 12, 334,
          n < 40 ? "Share  >  Add to Home Screen" : "Open the app to pair",
          0x1b6053, normal);
  } else {
    label(setup, 26, 143,
          ok        ? "Forwarding is on. Try Quick Shell or Live Peek."
          : pending ? "Approve forwarding in Activity."
                    : "Starting the daemon and agent setup.",
          0xced5df, normal);
    label(setup, 26, 182,
          ok        ? "$ notify-send OpenCode 'Build finished'"
          : pending ? "$ sudo sudo-touchd toggle --forward true"
                    : "/usr/local/bin/sudo-touchd",
          0x81dcca, normal);
    if (ok) {
      rect(setup, 26, 227, 232, 48, 0xffc477);
      label(setup, 43, 258, "Send test notification", 0x12181e, normal);
    }
  }
  if (ttl > 0) {
    rect(toast, 0, 0, 368, 72, 0x222832);
    rect(toast, 0, 0, 5, 72, 0xffc477);
    label(toast, 18, 25, "NOTIFICATION                       x", 0xffc477,
          normal);
    label(toast, 18, 51, notice, 0xf8f5ec, normal);
  }
}
static void message(char *s) {
  int a, b, c;
  if (sscanf(s, "m %d %d", &a, &b) == 2)
    XTestFakeMotionEvent(d, 0, a, b, 0);
  else if (sscanf(s, "b %d %d", &a, &b) == 2)
    XTestFakeButtonEvent(d, a, b, 0);
  else if (sscanf(s, "k %d %d", &a, &b) == 2)
    XTestFakeKeyEvent(d, a, b, 0);
  else if (sscanf(s, "q %d %8191s", &c, qr) == 2 && c > 0 && c <= 89) {
    n = c;
    XMoveResizeWindow(d, setup, 323, 119, 304, 344);
    XMapRaised(d, setup);
    strcpy(phase, "pair");
    paint();
  } else if (*s == 's') {
    sscanf(s + 1, "%31s", phase);
    if (!strcmp(phase, "hide"))
      XUnmapWindow(d, setup);
    else {
      XMoveResizeWindow(d, setup, 70, 90, 500, 330);
      XMapRaised(d, setup);
    }
    paint();
  } else if (*s == 'n') {
    snprintf(notice, sizeof notice, "%.37s", s + 2);
    ttl = 32;
    XMapRaised(d, toast);
    paint();
  } else if (*s == 't') {
    XUnmapWindow(d, setup);
    system("xterm -fn 9x15 -geometry 62x22+22+70 -bg '#111820' -fg ivory "
           "-title Terminal &");
  } else if (*s == 'r') {
    Window parent, root_window, *children;
    unsigned count;
    if (XQueryTree(d, setup, &root_window, &parent, &children, &count)) {
      if (children)
        XFree(children);
      if (parent != root)
        XMapRaised(d, parent);
    }
    XMapRaised(d, setup);
  }
}
int main() {
  struct termios t;
  tcgetattr(0, &t);
  cfmakeraw(&t);
  tcsetattr(0, TCSANOW, &t);
  fcntl(0, F_SETFL, O_NONBLOCK);
  signal(SIGCHLD, SIG_IGN);
  int fd = open("/dev/fb0", O_RDWR);
  unsigned *fb =
      mmap(NULL, W * H * 4, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (fb == MAP_FAILED) {
    perror("framebuffer");
    return 1;
  }
  for (int i = 0; i < 100 && !d; i++) {
    d = XOpenDisplay(NULL);
    if (!d)
      usleep(100000);
  }
  if (!d) {
    puts("No X display");
    return 1;
  }
  root = DefaultRootWindow(d);
  gc = DefaultGC(d, 0);
  normal = XLoadQueryFont(d, "9x15");
  big = XLoadQueryFont(d, "10x20");
  if (!normal)
    normal = XLoadQueryFont(d, "fixed");
  if (!big)
    big = normal;
  Pixmap bg = XCreatePixmap(d, root, W, H, 24);
  rect(bg, 0, 0, W, H, 0x123947);
  long colors[] = {0x87372c, 0xce5a30, 0xf8a94c, 0xffd18b};
  for (int i = 0; i < 4; i++) {
    XSetForeground(d, gc, colors[i]);
    XFillArc(d, bg, gc, 52 + i * 61, 102 + i * 45, 1040 - i * 122, 800 - i * 90,
             0, 360 * 64);
  }
  XSetWindowBackgroundPixmap(d, root, bg);
  XClearWindow(d, root);
  bar = XCreateSimpleWindow(d, root, 0, 0, W, 40, 0, 0, 0);
  XSetWindowAttributes attrs = {.override_redirect = True};
  XChangeWindowAttributes(d, bar, CWOverrideRedirect, &attrs);
  toast = XCreateSimpleWindow(d, root, 260, 50, 368, 72, 1, 0x527179, 0x222832);
  XChangeWindowAttributes(d, toast, CWOverrideRedirect, &attrs);
  XSelectInput(d, toast, ExposureMask | ButtonPressMask);
  setup = XCreateSimpleWindow(d, root, 70, 90, 500, 330, 0, 0, 0x181c23);
  XChangeWindowAttributes(d, setup, CWOverrideRedirect, &attrs);
  XStoreName(d, setup, "SudoLoco");
  XSizeHints hints = {.flags = USPosition | USSize,
                      .x = 70,
                      .y = 90,
                      .width = 500,
                      .height = 330};
  XSetWMNormalHints(d, setup, &hints);
  XSelectInput(d, setup, ExposureMask | ButtonPressMask);
  XSelectInput(d, bar, ExposureMask | ButtonPressMask);
  XMapWindow(d, bar);

  paint();
  puts("ready");
  fflush(stdout);
  char buf[10000];
  int len = 0;
  for (;;) {
    int got = read(0, buf + len, sizeof(buf) - 1 - len);
    if (got > 0) {
      len += got;
      buf[len] = 0;
      char *e;
      while ((e = strchr(buf, '\n'))) {
        *e = 0;
        message(buf);
        len -= e - buf + 1;
        memmove(buf, e + 1, len + 1);
      }
    }
    while (XPending(d)) {
      XEvent ev;
      XNextEvent(d, &ev);
      if (ev.type == Expose)
        paint();
      if (ev.type == ButtonPress) {
        int x = ev.xbutton.x, y = ev.xbutton.y;
        if (ev.xbutton.window == toast)
          ttl = 1;
        else if (ev.xbutton.window == bar) {
          if (x < 145)
            message("r");
          else if (x < 295)
            message("t");
          else if (x < 400)
            system("xclock -geometry 190x190+380+75 &");
        } else if (!strcmp(phase, "linked") && x >= 26 && x < 258 && y >= 227 &&
                   y < 275)
          system("notify-send OpenCode 'Build finished'");
      }
    }
    if (ttl && !--ttl)
      XUnmapWindow(d, toast);
    XImage *img = XGetImage(d, root, 0, 0, W, H, AllPlanes, ZPixmap);
    if (img) {
      memcpy(fb, img->data, W * H * 4);
      XDestroyImage(img);
    }
    usleep(80000);
  }
}
