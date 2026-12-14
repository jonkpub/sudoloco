// Optional Linux-only companion. Never setuid. No password conversation.
#define _GNU_SOURCE
#include <fcntl.h>
#include <pwd.h>
#include <security/pam_appl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <systemd/sd-login.h>
#include <unistd.h>

static int messages(int count, const struct pam_message **msg,
                    struct pam_response **reply, void *unused) {
    (void)unused;
    if (count <= 0 || count > PAM_MAX_NUM_MSG) return PAM_CONV_ERR;
    for (int i = 0; i < count; i++)
        if (msg[i]->msg_style != PAM_TEXT_INFO && msg[i]->msg_style != PAM_ERROR_MSG)
            return PAM_CONV_ERR;
    *reply = calloc(count, sizeof **reply);
    return *reply ? PAM_SUCCESS : PAM_BUF_ERR;
}

static int foreground(int pid, uid_t uid) {
    char path[80], line[1024], *session = NULL;
    struct stat exe, sudo_bin;
    snprintf(path, sizeof path, "/proc/%d/exe", pid);
    if (stat(path, &exe) || stat("/usr/bin/sudo", &sudo_bin) ||
        exe.st_uid || exe.st_dev != sudo_bin.st_dev || exe.st_ino != sudo_bin.st_ino)
        return 0;
    snprintf(path, sizeof path, "/proc/%d/stat", pid);
    FILE *f = fopen(path, "r");
    if (!f) return 0;
    char *end = fgets(line, sizeof line, f) ? strrchr(line, ')') : NULL;
    fclose(f);
    int group, tty, active;
    if (!end || sscanf(end+1, " %*c %*d %d %*d %d %d", &group, &tty, &active) != 3 ||
        tty <= 0 || group <= 0 || group != active) return 0;
    if (sd_pid_get_session(pid, &session) < 0) return 0;
    uid_t owner;
    int ok = sd_session_get_uid(session, &owner) == 0 && owner == uid &&
             sd_session_is_active(session) == 1 && sd_session_is_remote(session) == 0;
    free(session);
    return ok;
}

int main(int argc, char **argv) {
    if (argc != 3 || getuid() || geteuid()) return 1;
    char *end;
    long pid = strtol(argv[2], &end, 10);
    if (*end || pid < 2 || pid > 4194304) return 1;
    struct passwd *user = getpwnam(argv[1]);
    if (!user || !user->pw_uid) return 1;
    uid_t uid = user->pw_uid;
    int lock = open("/run/sudo-touch/fingerprint.lock", O_CREAT|O_NOFOLLOW|O_CLOEXEC|O_RDWR, 0600);
    if (lock < 0 || flock(lock, LOCK_EX|LOCK_NB) || !foreground(pid, uid)) return 1;
    struct stat config;
    if (lstat("/usr/local/libexec/sudoloco/pam.d/sudoloco-fingerprint", &config) ||
        !S_ISREG(config.st_mode) || config.st_uid || (config.st_mode & 022)) return 1;
    const struct pam_conv conv = {messages, NULL};
    pam_handle_t *pam = NULL;
    if (pam_start_confdir("sudoloco-fingerprint", argv[1], &conv,
        "/usr/local/libexec/sudoloco/pam.d", &pam) != PAM_SUCCESS) return 1;
    int result = pam_authenticate(pam, PAM_SILENT);
    const void *name = NULL;
    int matched = result == PAM_SUCCESS && pam_get_item(pam, PAM_USER, &name) == PAM_SUCCESS &&
                  name && !strcmp(name, argv[1]);
    return !(pam_end(pam, result) == PAM_SUCCESS && matched && foreground(pid, uid));
}
