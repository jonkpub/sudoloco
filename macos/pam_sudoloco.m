// Optional sudo_local module. Only the configured console account can use the
// root-owned daemon. Anything except an explicit approval falls through.
#import <Foundation/Foundation.h>
#include <pwd.h>
#include <security/pam_appl.h>
#include <security/pam_modules.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <sys/un.h>
#include <unistd.h>

static NSString *item(pam_handle_t *p, int key) {
  const void *s = NULL;
  if (pam_get_item(p, key, &s) != PAM_SUCCESS || !s)
    return @"";
  return [NSString stringWithUTF8String:s] ?: @"";
}

// KERN_PROCARGS2 also contains the environment. Read exactly argc arguments.
static NSString *command(void) {
  int mib[] = {CTL_KERN, KERN_PROCARGS2, getpid()};
  size_t size = 1024 * 1024;
  NSMutableData *bytes = [NSMutableData dataWithLength:size];
  if (sysctl(mib, 3, bytes.mutableBytes, &size, NULL, 0) || size <= sizeof(int))
    return nil;
  int count;
  memcpy(&count, bytes.bytes, sizeof(count));
  if (count < 1 || count > 2048)
    return nil;
  const char *cursor = (const char *)bytes.bytes + sizeof(count),
             *end = (const char *)bytes.bytes + size;
  while (cursor < end && *cursor)
    cursor++;
  while (cursor < end && !*cursor)
    cursor++;
  NSMutableArray *argv = [NSMutableArray array];
  for (int i = 0; i < count; i++) {
    const char *next = memchr(cursor, 0, end - cursor);
    if (!next)
      return nil;
    NSString *arg = [[NSString alloc] initWithBytes:cursor
                                             length:next - cursor
                                           encoding:NSUTF8StringEncoding];
    if (!arg)
      return nil;
    [argv addObject:arg];
    cursor = next + 1;
  }
  NSData *json = [NSJSONSerialization dataWithJSONObject:argv
                                                 options:0
                                                   error:nil];
  return [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
}

static BOOL request(int fd, NSDictionary *doc) {
  struct sockaddr_un addr = {.sun_family = AF_UNIX,
                             .sun_path = "/private/var/db/sudoloco/pam.sock"};
  struct timeval limit = {65, 0};
  int one = 1;
  if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof(one)) ||
      setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, sizeof(limit)) ||
      setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &limit, sizeof(limit)) ||
      connect(fd, (struct sockaddr *)&addr, sizeof(addr)))
    return NO;
  uid_t uid;
  gid_t gid;
  if (getpeereid(fd, &uid, &gid) || uid != 0)
    return NO;
  NSMutableData *line =
      [[NSJSONSerialization dataWithJSONObject:doc options:0
                                         error:nil] mutableCopy];
  [line appendBytes:"\n" length:1];
  if (!line || line.length > 131072 ||
      write(fd, line.bytes, line.length) != (ssize_t)line.length)
    return NO;
  char buf[16384];
  size_t n = 0;
  while (n < sizeof(buf)) {
    ssize_t got = read(fd, buf + n, sizeof(buf) - n);
    if (got <= 0)
      return NO;
    n += got;
    if (buf[n - 1] == '\n') {
      id reply = [NSJSONSerialization
          JSONObjectWithData:[NSData dataWithBytes:buf length:n]
                     options:0
                       error:nil];
      return [reply isKindOfClass:NSDictionary.class] &&
             reply[@"approved"] == (__bridge id)kCFBooleanTrue;
    }
  }
  return NO;
}

int pam_sm_authenticate(pam_handle_t *p, int flags, int argc,
                        const char **argv) {
  @autoreleasepool {
    NSString *user = item(p, PAM_USER);
    struct passwd *pw = getpwnam(user.UTF8String);
    if (!pw || pw->pw_uid < 501 || ![item(p, PAM_SERVICE) isEqual:@"sudo"])
      return PAM_IGNORE;
    NSString *owner =
        [NSString stringWithContentsOfFile:@"/private/var/db/sudoloco/owner"
                                  encoding:NSUTF8StringEncoding
                                     error:nil];
    if (![owner isEqual:@(pw->pw_uid).stringValue])
      return PAM_IGNORE;
    NSString *ruser = item(p, PAM_RUSER);
    if (ruser.length && ![user isEqual:ruser])
      return PAM_IGNORE;
    NSString *cmd = command();
    if (!cmd.length)
      return PAM_IGNORE;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0)
      return PAM_IGNORE;
    BOOL approved = request(
        fd, @{
          @"user" : user,
          @"ruser" : ruser,
          @"tty" : item(p, PAM_TTY),
          @"command" : cmd,
          @"cwd" : NSFileManager.defaultManager.currentDirectoryPath ?: @"",
          @"pid" : @(getpid()),
          @"process_chain" : @[ cmd ]
        });
    close(fd);
    return approved ? PAM_SUCCESS : PAM_IGNORE;
  }
}
int pam_sm_setcred(pam_handle_t *p, int flags, int argc, const char **argv) {
  return PAM_IGNORE;
}
