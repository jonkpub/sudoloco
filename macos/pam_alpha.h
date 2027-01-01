// Private helpers for the foreground macOS alpha. No desktop, agent or
// environment input participates in an authorization decision.
#include <crt_externs.h>
#include <fcntl.h>
#include <sys/stat.h>

#define ALPHA_DIR "/var/db/sudoloco-alpha"
#define ALPHA_SOCKET ALPHA_DIR "/pam.sock"

static BOOL alphaMetadata(const struct stat *st, mode_t type, mode_t mode) {
  return (st->st_mode & S_IFMT) == type && st->st_uid == 0 &&
         (st->st_mode & 07777) == mode;
}

static BOOL alphaOwnerBytes(uid_t uid, const char *bytes, size_t length) {
  NSString *expected = @(uid).stringValue;
  return uid >= 501 && length == expected.length &&
         !memcmp(bytes, expected.UTF8String, length);
}

// Only the administrator-selected local account can ask this daemon.
// Missing owner, wrong permissions or a link leaves authentication local.
static BOOL alphaOwner(uid_t uid) {
  struct stat st;
  if (uid < 501 || lstat(ALPHA_DIR, &st) || !alphaMetadata(&st, S_IFDIR, 0700) ||
      lstat(ALPHA_SOCKET, &st) || !alphaMetadata(&st, S_IFSOCK, 0600))
    return NO;
  int fd = open(ALPHA_DIR "/owner", O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0)
    return NO;
  char value[16];
  ssize_t n = -1;
  if (!fstat(fd, &st) && alphaMetadata(&st, S_IFREG, 0600) && st.st_nlink == 1 &&
      st.st_size > 0 && st.st_size < (off_t)sizeof(value))
    n = read(fd, value, sizeof(value));
  close(fd);
  return n > 0 && n == st.st_size && alphaOwnerBytes(uid, value, (size_t)n);
}

static BOOL alphaAccount(NSString *user, NSString *requester) {
  if (!user.length || user.length > 64 || ![user isEqual:requester])
    return NO;
  for (NSUInteger i = 0; i < user.length; ++i) {
    unichar c = [user characterAtIndex:i];
    if (c < 33 || c > 126)
      return NO;
  }
  return YES;
}

// In a PAM module the current process is sudo. Read its argv directly,
// never the environment or an ancestor. As on Linux this is advisory
// context, not evidence of command execution or the run-as account.
static NSString *alphaCommand(int count, const char *const *args) {
  if (!args || count < 1 || count > 1024 || !args[0] ||
      (strcmp(args[0], "sudo") && strcmp(args[0], "/usr/bin/sudo")))
    return nil;
  NSMutableString *out = [NSMutableString string];
  for (int i = 0; i < count; ++i) {
    const char *arg = args[i];
    if (!arg)
      return nil;
    size_t length = strnlen(arg, 1025);
    if (length > 1024)
      return nil;
    for (size_t j = 0; j < length; ++j)
      if ((unsigned char)arg[j] > 126)
        return nil;
    NSString *text = [NSString stringWithUTF8String:arg];
    if (!length || strspn(arg, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_./:=+,") != length) {
      NSData *json = [NSJSONSerialization dataWithJSONObject:text
          options:NSJSONWritingFragmentsAllowed | NSJSONWritingWithoutEscapingSlashes error:nil];
      text = [[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding];
      if (!text)
        return nil;
    }
    if (i)
      [out appendString:@" "];
    [out appendString:text];
    if (out.length > 1024)
      return nil;
  }
  return out;
}

static NSString *alphaDirectory(void) {
  char path[257];
  if (!getcwd(path, sizeof(path)) || *path != '/')
    return @"";
  for (const unsigned char *p = (unsigned char *)path; *p; ++p)
    if (*p < 32 || *p > 126)
      return @"";
  return [NSString stringWithUTF8String:path] ?: @"";
}

static NSDictionary *alphaDocument(NSString *user, NSString *requester,
                                   NSString *cmd, NSString *cwd, pid_t pid) {
  if (!alphaAccount(user, requester) || !cmd.length || pid <= 1)
    return nil;
  return @{@"user":user, @"ruser":requester, @"pid":@(pid), @"tty":@"",
           @"command":cmd, @"cwd":cwd, @"process_chain":@[@"sudo"]};
}

// Match PamSocketResponse. A reply is feedback, never an approval. Reject
// contradictory fields and avoid writing untrusted controls to a terminal.
static BOOL alphaDecision(NSDictionary *response, NSString **line) {
  *line = nil;
  id flag = response[@"approved"];
  BOOL approved = flag == (__bridge id)kCFBooleanTrue;
  if ((!approved && flag != (__bridge id)kCFBooleanFalse) ||
      ![response[@"reason"] isKindOfClass:NSString.class])
    return NO;
  NSDictionary *feedback = response[@"feedback"];
  if (!feedback)
    return approved;
  if (![feedback isKindOfClass:NSDictionary.class])
    return NO;
  NSString *kind = feedback[@"decision"];
  NSString *message = feedback[@"message"];
  if (![kind isKindOfClass:NSString.class] || ![message isKindOfClass:NSString.class] ||
      !message.length || message.length > 560 ||
      [message rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound ||
      [message rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet].location != NSNotFound)
    return NO;
  NSString *label = nil;
  if (approved && [kind isEqual:@"approve"]) label = @"approved";
  if (!approved && [kind isEqual:@"reply"]) label = @"reply (not approved)";
  if (!approved && [kind isEqual:@"decline"]) label = @"declined";
  if (!label)
    return NO;
  *line = [NSString stringWithFormat:@"SudoLoco · %@ · %@", label, message];
  return approved;
}

static void alphaNotice(NSString *line) {
  if (!line.length)
    return;
  int fd = open("/dev/tty", O_WRONLY | O_NOCTTY | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0)
    return;
  if (isatty(fd))
    (void)dprintf(fd, "%s\n", line.UTF8String);
  close(fd);
}
