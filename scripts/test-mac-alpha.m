// Unprivileged only. Exercise the module's real serializer and decisions
// over a local socketpair. Never start PAM, call sudo or open a live socket.
#define SUDOLOCO_ALPHA 1
#import "../macos/pam_sudoloco.m"
#include <assert.h>
#include <dlfcn.h>

typedef int (*entry)(pam_handle_t *, int, int, const char **);

static void checkBundle(const char *path) {
  void *bundle = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  assert(bundle);
  entry auth = (entry)dlsym(bundle, "pam_sm_authenticate");
  entry cred = (entry)dlsym(bundle, "pam_sm_setcred");
  assert(auth && cred);
  assert(auth(NULL, 0, 0, NULL) == PAM_IGNORE);
  assert(cred(NULL, 0, 0, NULL) == PAM_IGNORE);
  dlclose(bundle);
}

static void checkInputs(void) {
  struct stat st = {.st_mode = S_IFREG | 0600, .st_uid = 0};
  assert(alphaMetadata(&st, S_IFREG, 0600));
  assert(!alphaMetadata(&st, S_IFSOCK, 0600));
  st.st_uid = 501;
  assert(!alphaMetadata(&st, S_IFREG, 0600));
  st.st_uid = 0;
  st.st_mode |= 0020;
  assert(!alphaMetadata(&st, S_IFREG, 0600));
  assert(alphaOwnerBytes(501, "501", 3));
  assert(!alphaOwnerBytes(501, "502", 3));
  assert(!alphaOwnerBytes(501, "501\n", 4));
  assert(!alphaOwnerBytes(501, "501\0x", 5));
  assert(!alphaOwnerBytes(501, "0501", 4));
  assert(!alphaOwnerBytes(501, "", 0));
  assert(!alphaOwnerBytes(0, "0", 1));
  assert(alphaAccount(@"fixture", @"fixture"));
  assert(!alphaAccount(@"fixture", @""));
  assert(!alphaAccount(@"fixture", @"another"));
  assert(!alphaAccount(@"bad\nname", @"bad\nname"));
  assert(!alphaAccount(@"", @""));

  const char *args[] = {"sudo", "two words", "", "line\nbreak", "a\"b"};
  assert([alphaCommand(5, args) isEqual:@"sudo \"two words\" \"\" \"line\\nbreak\" \"a\\\"b\""]);
  const char *bad[] = {"sudo", "\xff"};
  const char *partial[] = {"sudo", NULL};
  const char *unknown[] = {"other", "sudo"};
  assert(!alphaCommand(2, bad) && !alphaCommand(2, partial));
  assert(!alphaCommand(2, unknown) && !alphaCommand(0, NULL));
  char large[1021];
  memset(large, 'a', sizeof(large));
  large[sizeof(large) - 1] = 0;
  const char *longArgs[] = {"sudo", large};
  assert(!alphaCommand(2, longArgs));
  large[sizeof(large) - 2] = 0;
  assert(alphaCommand(2, longArgs).length == 1024);
  assert(!alphaDocument(@"fixture", @"other", @"sudo id", @"/", 42));
  assert(!alphaDocument(@"fixture", @"fixture", nil, @"/", 42));
}

static void checkReplies(void) {
  NSString *line = nil;
  assert(!alphaDecision(nil, &line));
  assert(!alphaDecision(@{@"approved":@1, @"reason":@"wrong type"}, &line));
  assert(!alphaDecision(@{@"approved":@YES}, &line));
  assert(!alphaDecision(@{@"approved":@NO, @"reason":@"expired"}, &line) && !line);
  assert(alphaDecision(@{@"approved":@YES, @"reason":@"approved"}, &line) && !line);
  for (NSString *kind in @[@"approve", @"reply", @"decline"]) {
    BOOL ok = [kind isEqual:@"approve"];
    NSDictionary *feedback = @{@"decision":kind, @"message":@"test message"};
    NSDictionary *response = @{@"approved":@(ok), @"reason":@"fixture", @"feedback":feedback};
    assert(alphaDecision(response, &line) == ok);
    assert([line containsString:@"test message"]);
    if ([kind isEqual:@"reply"])
      assert([line containsString:@"not approved"]);
    NSDictionary *conflict = @{@"approved":@(!ok), @"reason":@"fixture", @"feedback":feedback};
    assert(!alphaDecision(conflict, &line) && !line);
  }
  for (id message in @[@"two\nlines", @"\x1b[31m", @"", @1]) {
    NSDictionary *feedback = @{@"decision":@"reply", @"message":message};
    NSDictionary *response = @{@"approved":@NO, @"reason":@"fixture", @"feedback":feedback};
    assert(!alphaDecision(response, &line) && !line);
  }
}

typedef enum { Malformed, Accepted, Refused, Replied } Outcome;

static NSData *wire(NSDictionary *doc, const char *reply, Outcome outcome) {
  int fds[2];
  assert(socketpair(AF_UNIX, SOCK_STREAM, 0, fds) == 0);
  int space = 32768;
  assert(setsockopt(fds[1], SOL_SOCKET, SO_SNDBUF, &space, sizeof(space)) == 0);
  size_t n = strlen(reply);
  assert(write(fds[1], reply, n) == (ssize_t)n);
  assert(shutdown(fds[1], SHUT_WR) == 0);
  NSDictionary *got = exchangeFrame(fds[0], doc);
  assert((got != nil) == (outcome != Malformed));
  NSString *line = nil;
  assert(alphaDecision(got, &line) == (outcome == Accepted));
  assert([line containsString:@"reply (not approved)"] == (outcome == Replied));
  assert(shutdown(fds[0], SHUT_WR) == 0);
  NSData *packet = [[[NSFileHandle alloc] initWithFileDescriptor:fds[1] closeOnDealloc:NO]
                    readDataToEndOfFile];
  close(fds[0]);
  close(fds[1]);
  assert([[[NSString alloc] initWithData:packet encoding:NSUTF8StringEncoding] hasSuffix:@"\n"]);
  assert([[NSJSONSerialization JSONObjectWithData:packet options:0 error:nil] isEqual:doc]);
  return packet;
}

int main(int argc, char **argv) {
  if (geteuid() == 0 || argc != 2)
    return 2;
  @autoreleasepool {
    checkBundle(argv[1]);
    checkInputs();
    checkReplies();
    const char *args[] = {"/usr/bin/sudo", "-k", "/usr/bin/id", "-u"};
    NSDictionary *doc = alphaDocument(@"fixture", @"fixture", alphaCommand(4, args), @"/", 42);
    assert([doc[@"command"] isEqual:@"/usr/bin/sudo -k /usr/bin/id -u"]);
    wire(doc, "", Malformed);
    wire(doc, "{\"approved\":true,\"reason\":\"approved\"}\n", Accepted);
    wire(doc, "{\"approved\":1,\"reason\":\"wrong type\"}\n", Refused);
    wire(doc, "{\"approved\":false,\"reason\":\"expired\"}\n", Refused);
    wire(doc, "not json\n", Malformed);
    wire(doc, "[]\n", Malformed);
    wire(doc, "{\"approved\":true}\n{}\n", Malformed);
    char oversized[16386];
    memset(oversized, ' ', sizeof(oversized));
    memcpy(oversized, "{}", 2);
    oversized[sizeof(oversized) - 2] = '\n';
    oversized[sizeof(oversized) - 1] = 0;
    wire(doc, oversized, Malformed);
    wire(doc, "{\"approved\":true,\"reason\":\"missing delimiter\"}", Malformed);
    NSData *packet = wire(doc, "{\"approved\":false,\"reason\":\"fixture\","
                          "\"feedback\":{\"decision\":\"reply\",\"message\":\"wait\"}}\n", Replied);
    // A fixed synthetic request for the Rust socket parser in CI.
    assert(fwrite(packet.bytes, 1, packet.length, stdout) == packet.length);
  }
}
