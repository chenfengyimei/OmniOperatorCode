// Fixed, sealed inputs only. The development guest receives its entire
// candidate in one dedicated input, under a separate envelope. These are
// deliberately generous safety ceilings for large repositories. They are
// shared by the host, container and copied guest entry point.
export const inputLimits = Object.freeze({
  count: 65536,
  file: 256 * 1024 * 1024,
  total: 2 * 1024 * 1024 * 1024,
});
export const developmentResources = Object.freeze({
  memoryBytes: 8 * 1024 * 1024 * 1024,
  scratchBytes: 4 * 1024 * 1024 * 1024,
  // Linux cgroups count JVM threads as well as the launcher and supervisor.
  linuxTasks: 512,
});
