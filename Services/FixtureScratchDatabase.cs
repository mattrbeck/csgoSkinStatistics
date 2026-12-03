using System.Diagnostics;

namespace CSGOSkinAPI.Services
{
    // Fixture mode's database: a scratch file per process in the temp directory, so canned items
    // never reach a real item cache and two fixture servers never share one.
    //
    // The file is removed when the server stops - but only when it is allowed to stop. A server
    // that is killed outright runs no shutdown code, and that is the usual end of one: it is how
    // Playwright stops the server it started, and how a port is cleared by hand. Each of those left
    // three files behind for good. So the next fixture server to start clears up after the ones
    // before it: any scratch database whose process is no longer running is abandoned.
    internal static partial class FixtureScratchDatabase
    {
        [GeneratedRegex(@"^skinstats-fixtures-(?<pid>\d+)\.db(-wal|-shm)?$")]
        private static partial Regex ScratchFile();

        internal static string PathFor(int processId, string? directory = null) =>
            Path.Combine(directory ?? Path.GetTempPath(), $"skinstats-fixtures-{processId}.db");

        // Removes every scratch database in `directory` that no running process owns, and any left
        // under this process's own id by an earlier holder of it (which would otherwise be opened
        // as if it were new). Returns how many databases were removed. Call before opening one.
        internal static int SweepAbandoned(string? directory = null, Func<int, bool>? isRunning = null)
        {
            directory ??= Path.GetTempPath();
            isRunning ??= IsRunning;

            var owners = new HashSet<int>();
            foreach (var file in Directory.EnumerateFiles(directory, "skinstats-fixtures-*"))
            {
                var match = ScratchFile().Match(Path.GetFileName(file));
                if (match.Success && int.TryParse(match.Groups["pid"].Value, out var pid))
                {
                    owners.Add(pid);
                }
            }

            var removed = 0;
            foreach (var pid in owners)
            {
                if (pid != Environment.ProcessId && isRunning(pid))
                {
                    continue;
                }
                Delete(PathFor(pid, directory));
                removed++;
            }
            return removed;
        }

        // The database and the two files WAL mode keeps beside it. Best effort: a file that cannot
        // be removed now is found again by the next sweep.
        internal static void Delete(string databasePath)
        {
            foreach (var suffix in new[] { "", "-wal", "-shm" })
            {
                try
                {
                    File.Delete(databasePath + suffix);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                }
            }
        }

        private static bool IsRunning(int processId)
        {
            try
            {
                using var process = Process.GetProcessById(processId);
                return !process.HasExited;
            }
            catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
            {
                // No such process.
                return false;
            }
        }
    }
}
