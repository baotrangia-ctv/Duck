async function notifyCreator(task, clickRecord, seatalk, findInMemoryTask, content) {
  const creator = String(task.creator || "").trim().toLowerCase();
  if (!creator) return { status: "skipped_unresolved", error: "" };
  if (creator === String(task.pic || "").trim().toLowerCase()) return { status: "skipped_self", error: "" };
  try {
    const employeeCode = findInMemoryTask?.(task.id)?.creatorEmployeeCode
      || await seatalk?.getEmployeeCodeByEmail?.(creator);
    if (!employeeCode) return { status: "skipped_unresolved", error: "" };
    if (employeeCode === clickRecord?.parsed?.employeeCode) return { status: "skipped_self", error: "" };
    await seatalk.sendSingleChat(employeeCode, {
      tag: "text",
      text: { format: 2, content },
    });
    return { status: "sent", error: "" };
  } catch (error) {
    return { status: "failed", error: error.message };
  }
}

export { notifyCreator };
