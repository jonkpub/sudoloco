// Run unprivileged with the path to the packaged module. Never invokes sudo
// or pam_authenticate, and never installs a module or changes PAM policy.
#include <assert.h>
#include <dlfcn.h>
#include <pwd.h>
#include <security/pam_appl.h>
#include <stdio.h>
#include <unistd.h>

typedef int (*entry)(pam_handle_t *, int, int, const char **);

int main(int argc, char **argv) {
    if (argc != 2 || geteuid() == 0) return 2;
    void *module = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
    if (!module) {
        fprintf(stderr, "%s\n", dlerror());
        return 1;
    }
    entry auth = (entry)dlsym(module, "pam_sm_authenticate");
    entry cred = (entry)dlsym(module, "pam_sm_setcred");
    assert(auth && cred);
    const struct pam_conv conv = {0};
    pam_handle_t *handle = NULL;
    struct passwd *user = getpwuid(getuid());
    assert(user);
    assert(pam_start("login", user->pw_name, &conv, &handle) == PAM_SUCCESS);
    assert(auth(handle, 0, 0, NULL) == PAM_IGNORE);
    assert(cred(handle, 0, 0, NULL) == PAM_IGNORE);
    assert(pam_end(handle, PAM_SUCCESS) == PAM_SUCCESS);
    assert(pam_start("sudo", "root", &conv, &handle) == PAM_SUCCESS);
    assert(auth(handle, 0, 0, NULL) == PAM_IGNORE);
    assert(pam_end(handle, PAM_SUCCESS) == PAM_SUCCESS);
    dlclose(module);
    puts("PASS: packaged PAM module ignores other services and root");
}
