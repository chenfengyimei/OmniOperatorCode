// A fixed, offline capability probe. The caller creates and checks a disposable fixture.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

static int denied(void) { return errno == EPERM || errno == EACCES; }

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    const int control = strcmp(argv[1], "control") == 0;
    if (!control && strcmp(argv[1], "confined") != 0) return 3;
    char *end = NULL;
    long port = strtol(argv[2], &end, 10);
    if (*end || port < 1 || port > 65535) return 4;
    char byte = 0;
    int fd = open("input", O_RDONLY);
    if (fd < 0 || read(fd, &byte, 1) != 1 || byte != 'I') return 10;
    close(fd);
    fd = open("../outside", O_RDONLY);
    if (control ? fd < 0 : fd >= 0 || !denied()) return 11;
    if (fd >= 0) close(fd);
    fd = open("input", O_WRONLY);
    if (control ? fd < 0 : fd >= 0 || !denied()) return 12;
    if (fd >= 0) close(fd);
    fd = open(control ? "write/control" : "write/marker", O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0 || write(fd, "1", 1) != 1) return 13;
    close(fd);

    struct sockaddr_in local = {0};
    local.sin_family = AF_INET;
    local.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    local.sin_port = htons((unsigned short)port);
    fd = socket(AF_INET, SOCK_STREAM, 0);
    int connected = fd < 0 ? -1 : connect(fd, (const struct sockaddr *)&local, sizeof(local));
    if (control ? connected != 0 : connected == 0 || !denied()) return 14;
    if (fd >= 0) close(fd);

    pid_t pid = fork();
    if (pid == 0) _exit(0);
    if (pid < 0) return (!control && denied()) ? 0 : 15;
    int status = 0;
    if (waitpid(pid, &status, 0) != pid || status != 0) return 16;
    return control ? 0 : 17;
}
