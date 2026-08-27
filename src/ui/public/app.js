import { integerIdOrNull as itemId } from "./value-utils.js";

(() => {
  "use strict";

  const dom = Object.fromEntries(
    [
      "pageTitle",
      "uploadView",
      "workspaceView",
      "completionView",
      "dropZone",
      "archiveInput",
      "chooseFileButton",
      "replaceArchiveButton",
      "uploadStatus",
      "workspaceHeading",
      "projectDescription",
      "projectNameInput",
      "costMetricInput",
      "costMetricHelp",
      "metricGrid",
      "recipeCard",
      "applyRecipeButton",
      "milestoneList",
      "milestoneCountBadge",
      "boardList",
      "boardCountBadge",
      "peopleList",
      "peopleCountBadge",
      "includeAllPeopleButton",
      "includeNoPeopleButton",
      "restoreAssignmentsCheckbox",
      "assignmentPolicyHelp",
      "selectionCount",
      "ticketIdFilter",
      "applyIdFilterButton",
      "bulkStageSelect",
      "applyStageButton",
      "ticketSearch",
      "includeAllButton",
      "includeNoneButton",
      "ticketTableBody",
      "emptyTable",
      "visibleCount",
      "generateSummary",
      "generateDetail",
      "generatePlanButton",
      "completionCopy",
      "completionStats",
      "downloadPlanLink",
      "downloadManifestLink",
      "returnToPlanButton",
      "executionCard",
      "executionHeading",
      "executionDangerBadge",
      "executionDescription",
      "executionTarget",
      "executionBoards",
      "executionAvailability",
      "executePlanButton",
      "executionProgress",
      "executionProgressHeading",
      "executionStatusPill",
      "executionStatusMessage",
      "executionProgressBar",
      "executionEvents",
      "executionResult",
      "editDialog",
      "editForm",
      "editTicketId",
      "editTitle",
      "editDescription",
      "editEstimatedCost",
      "closeDialogButton",
      "cancelEditButton",
      "executeDialog",
      "executeDialogHeading",
      "executeForm",
      "closeExecuteDialogButton",
      "cancelExecuteButton",
      "confirmProjectSummary",
      "confirmProjectTerm",
      "confirmBoardSummary",
      "confirmWorkItemSummary",
      "confirmPeopleSummary",
      "confirmAssignmentSummary",
      "confirmProjectName",
      "confirmAcknowledgement",
      "confirmAcknowledgementText",
      "executeDangerTitle",
      "executeDangerDescription",
      "executeDialogError",
      "confirmExecuteButton",
      "toast",
    ].map((id) => [id, document.getElementById(id)]),
  );

  const state = {
    sessionId: null,
    fileName: "",
    project: {},
    costMetric: { id: null, name: null },
    summary: {},
    milestones: [],
    boards: [],
    users: [],
    includeAssignments: false,
    workItems: [],
    stages: [],
    categories: [],
    priorities: [],
    search: "",
    editingId: null,
    toastTimer: null,
    planResult: null,
    execution: null,
    executionStatusUrl: null,
    executionPollTimer: null,
    executionActive: false,
    executionTerminal: null,
    executionEvents: [],
  };

  function normalizedName(value) {
    return String(value ?? "")
      .trim()
      .replace(/\s+/gu, " ")
      .toLocaleLowerCase("en-US");
  }

  function asNumber(value, fallback = 0) {
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function stringValue(value, fallback = "") {
    return typeof value === "string" ? value : fallback;
  }

  function firstDefined(...values) {
    return values.find((value) => value !== undefined && value !== null);
  }

  function entityId(entity, keys) {
    for (const key of keys) {
      const id = itemId(entity?.[key]);
      if (id !== null) return id;
    }
    return null;
  }

  function nameFrom(value, fallback) {
    if (typeof value === "string" && value.trim() !== "") return value;
    if (value && typeof value === "object" && typeof value.name === "string") {
      return value.name;
    }
    return fallback;
  }

  function uniqueOptions(primary, items, config) {
    const result = [];
    const seen = new Set();
    const add = (id, name) => {
      if (id === null || seen.has(id)) return;
      seen.add(id);
      result.push({ id, name: name || `${config.fallback} ${String(id)}` });
    };

    if (Array.isArray(primary)) {
      for (const option of primary) {
        const id = entityId(option, config.optionKeys);
        add(id, nameFrom(option, ""));
      }
    }
    for (const item of items) {
      add(item[config.itemId], item[config.itemName]);
    }
    return result.sort((left, right) => left.id - right.id);
  }

  function normalizeArchiveResponse(payload) {
    const root = payload?.data && typeof payload.data === "object" ? payload.data : payload;
    if (!root || typeof root !== "object") throw new Error("The server returned an invalid archive summary.");

    const manifest = root.manifest && typeof root.manifest === "object" ? root.manifest : root;
    const sessionId = firstDefined(root.sessionId, manifest.sessionId);
    if (typeof sessionId !== "string" || sessionId.trim() === "") {
      throw new Error("The archive response did not include a session ID.");
    }

    const rawMilestones = firstDefined(manifest.milestones, root.milestones, []);
    const rawBoards = firstDefined(manifest.boards, root.boards);
    const rawUsers = firstDefined(manifest.users, root.users, root.projectUsers, []);
    const rawWorkItems = firstDefined(manifest.workItems, root.workItems, manifest.tickets, root.tickets);
    if (
      !Array.isArray(rawMilestones) ||
      !Array.isArray(rawBoards) ||
      !Array.isArray(rawUsers) ||
      !Array.isArray(rawWorkItems)
    ) {
      throw new Error("The archive response did not include boards and work items.");
    }

    const milestones = rawMilestones.map((raw, index) => {
      const id = entityId(raw, ["id", "milestoneId"]);
      if (id === null) throw new Error(`Milestone ${String(index + 1)} has no valid ID.`);
      const name = nameFrom(raw.name, `Milestone ${String(id)}`);
      return { id, name, sourceName: name };
    });

    const boards = rawBoards.map((raw, index) => {
      const id = entityId(raw, ["id", "boardId"]);
      if (id === null) throw new Error(`Board ${String(index + 1)} has no valid ID.`);
      return {
        id,
        name: nameFrom(raw.name, `Board ${String(id)}`),
        sourceName: nameFrom(raw.name, `Board ${String(id)}`),
        description: stringValue(raw.description),
        info: stringValue(raw.info),
        milestoneId: entityId(raw, ["milestoneId"]),
        included: raw.included !== false,
        sourceRow: { ...raw },
      };
    });

    const users = rawUsers.map((raw, index) => {
      const id = entityId(raw, ["id", "userId"]);
      if (id === null) throw new Error(`Project user ${String(index + 1)} has no valid ID.`);
      return {
        id,
        username: stringValue(raw.username, `user-${String(id)}`),
        fullName: stringValue(raw.fullName),
        isActive: raw.isActive !== false,
        isAdmin: raw.isAdmin === true,
        // Adding people to a destination project is an external side effect,
        // so missing values stay off rather than silently selecting everyone.
        included: raw.included === true,
      };
    });

    const workItems = rawWorkItems.map((raw, index) => {
      const id = entityId(raw, ["id", "workItemId"]);
      if (id === null) throw new Error(`Work item ${String(index + 1)} has no valid ID.`);
      const boardId = entityId(raw, ["boardId"]);
      const stageId = entityId(raw.stage, ["id", "stageId"]) ?? entityId(raw, ["stageId"]);
      const categoryId =
        entityId(raw.category, ["id", "categoryId"]) ?? entityId(raw, ["categoryId"]);
      const importanceLevelId =
        entityId(raw.importanceLevel, ["id", "importanceLevelId"]) ??
        entityId(raw.priority, ["id", "importanceLevelId"]) ??
        entityId(raw, ["importanceLevelId", "priorityId"]);
      return {
        id,
        included: raw.included !== false,
        title: stringValue(raw.title, `Work item ${String(id)}`),
        description: stringValue(raw.description),
        boardId,
        boardName: nameFrom(raw.board, stringValue(raw.boardName, boardId === null ? "Backlog" : "")),
        stageId,
        stageName: nameFrom(raw.stage, stringValue(raw.stageName)),
        categoryId,
        categoryName: nameFrom(raw.category, stringValue(raw.categoryName)),
        importanceLevelId,
        priorityName: nameFrom(
          firstDefined(raw.importanceLevel, raw.priority),
          stringValue(firstDefined(raw.importanceLevelName, raw.priorityName)),
        ),
        estimatedCost: asNumber(raw.estimatedCost, 0),
        sourceRow: { ...raw },
      };
    });

    const boardNames = new Map(boards.map((board) => [board.id, board.name]));
    for (const item of workItems) {
      if (!item.boardName) item.boardName = item.boardId === null ? "Backlog" : boardNames.get(item.boardId) ?? `Board ${String(item.boardId)}`;
      if (item.boardId !== null && boards.find((board) => board.id === item.boardId)?.included === false) {
        item.included = false;
      }
    }

    const stages = uniqueOptions(
      firstDefined(manifest.stages, root.stages, manifest.masterData?.stages),
      workItems,
      {
        optionKeys: ["id", "stageId"],
        itemId: "stageId",
        itemName: "stageName",
        fallback: "Stage",
      },
    );
    const categories = uniqueOptions(
      firstDefined(manifest.categories, root.categories, manifest.masterData?.categories),
      workItems,
      {
        optionKeys: ["id", "categoryId"],
        itemId: "categoryId",
        itemName: "categoryName",
        fallback: "Category",
      },
    );
    const priorities = uniqueOptions(
      firstDefined(
        manifest.importanceLevels,
        root.importanceLevels,
        manifest.priorities,
        root.priorities,
        manifest.masterData?.importanceLevels,
      ),
      workItems,
      {
        optionKeys: ["id", "importanceLevelId", "priorityId"],
        itemId: "importanceLevelId",
        itemName: "priorityName",
        fallback: "Priority",
      },
    );

    const projectValue = firstDefined(manifest.project, root.project, manifest.sourceProject, root.sourceProject, {});
    const project = {
      ...(projectValue && typeof projectValue === "object" ? projectValue : {}),
      name: nameFrom(projectValue?.name, "Project export"),
    };
    const rawCostMetric = firstDefined(manifest.costMetric, root.costMetric, {});
    const costMetric = {
      id: entityId(rawCostMetric, ["id", "costMetricId"]),
      name:
        typeof rawCostMetric === "string"
          ? rawCostMetric
          : stringValue(firstDefined(rawCostMetric?.name, rawCostMetric?.value)) || null,
    };
    return {
      sessionId,
      project,
      costMetric,
      summary: firstDefined(manifest.summary, root.summary, manifest.counts, root.counts, {}),
      milestones,
      boards,
      users,
      includeAssignments: firstDefined(manifest.includeAssignments, root.includeAssignments) === true,
      workItems,
      stages,
      categories,
      priorities,
    };
  }

  function setStep(active) {
    const order = ["upload", "curate", "complete"];
    const currentIndex = order.indexOf(active);
    for (const element of document.querySelectorAll("[data-step]")) {
      const index = order.indexOf(element.dataset.step);
      element.classList.toggle("is-current", index === currentIndex);
      element.classList.toggle("is-complete", index < currentIndex);
      if (index === currentIndex) element.setAttribute("aria-current", "step");
      else element.removeAttribute("aria-current");
      const number = element.querySelector(".step-number");
      if (number) number.textContent = index < currentIndex ? "✓" : String(index + 1);
    }
  }

  function setView(view) {
    dom.uploadView.hidden = view !== "upload";
    dom.workspaceView.hidden = view !== "curate";
    dom.completionView.hidden = view !== "complete";
    setStep(view);
    if (view === "upload") dom.pageTitle.textContent = "Start with a HacknPlan export";
    if (view === "curate") dom.pageTitle.textContent = "Shape your import plan";
    if (view === "complete") dom.pageTitle.textContent = "Plan ready for review";
  }

  async function errorFromResponse(response) {
    try {
      const payload = await response.json();
      if (typeof payload?.error === "string" && payload.error.trim() !== "") return payload.error;
      if (
        payload?.error &&
        typeof payload.error === "object" &&
        typeof payload.error.message === "string"
      ) {
        const details = Array.isArray(payload.error.details)
          ? payload.error.details.filter((item) => typeof item === "string")
          : [];
        return [payload.error.message, ...details].join(" · ");
      }
    } catch {
      // The status text below is safer than exposing a malformed response body.
    }
    return `${response.status} ${response.statusText || "Request failed"}`;
  }

  function showToast(message, error = false) {
    if (state.toastTimer !== null) window.clearTimeout(state.toastTimer);
    dom.toast.textContent = message;
    dom.toast.classList.toggle("is-error", error);
    dom.toast.hidden = false;
    state.toastTimer = window.setTimeout(() => {
      dom.toast.hidden = true;
      state.toastTimer = null;
    }, error ? 6500 : 3600);
  }

  function setUploadBusy(busy, message = "") {
    dom.dropZone.classList.toggle("is-busy", busy);
    dom.chooseFileButton.disabled = busy;
    dom.replaceArchiveButton.disabled = busy;
    dom.uploadStatus.textContent = message;
    dom.chooseFileButton.textContent = busy ? "Reading export…" : "Choose export";
    dom.dropZone.setAttribute("aria-busy", String(busy));
  }

  async function uploadArchive(file) {
    if (!(file instanceof File)) return;
    if (state.executionActive) {
      showToast("The current HacknPlan import is still running. Wait for it to finish before loading another export.", true);
      return;
    }
    if (!file.name.toLocaleLowerCase("en-US").endsWith(".zip")) {
      showToast("Choose a .zip export from HacknPlan.", true);
      return;
    }
    if (file.size === 0) {
      showToast("That ZIP is empty. Choose the original HacknPlan export.", true);
      return;
    }

    setUploadBusy(true, `Inspecting ${file.name}…`);
    try {
      const response = await fetch("/api/archive", {
        method: "POST",
        headers: {
          "Content-Type": "application/zip",
          "X-Archive-Name": encodeURIComponent(file.name),
        },
        body: file,
      });
      if (!response.ok) throw new Error(await errorFromResponse(response));
      const normalized = normalizeArchiveResponse(await response.json());
      clearExecutionPolling();
      Object.assign(state, normalized, {
        fileName: file.name,
        search: "",
        editingId: null,
        planResult: null,
        execution: null,
        executionStatusUrl: null,
        executionActive: false,
        executionTerminal: null,
        executionEvents: [],
      });
      dom.ticketIdFilter.value = "";
      dom.ticketSearch.value = "";
      renderWorkspace();
      setView("curate");
      dom.workspaceHeading.focus?.();
      showToast(`${file.name} is ready to curate.`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The archive could not be loaded.", true);
      dom.uploadStatus.textContent = "The export could not be loaded. Check the ZIP and try again.";
    } finally {
      setUploadBusy(false, dom.uploadStatus.textContent);
      dom.archiveInput.value = "";
    }
  }

  function sourceCount(keys, fallback) {
    for (const key of keys) {
      const value = state.summary?.[key];
      if (Number.isFinite(Number(value))) return Number(value);
    }
    return fallback;
  }

  function createMetric(value, label) {
    const card = document.createElement("article");
    card.className = "metric-card";
    const count = document.createElement("strong");
    count.textContent = Number(value).toLocaleString();
    const caption = document.createElement("span");
    caption.textContent = label;
    card.append(count, caption);
    return card;
  }

  function renderWorkspace() {
    const projectName = nameFrom(state.project?.name, state.fileName.replace(/\.zip$/iu, "") || "Project export");
    dom.workspaceHeading.textContent = projectName;
    dom.projectDescription.textContent = stringValue(
      firstDefined(state.project?.description, state.project?.info),
      `Loaded from ${state.fileName}. Review its structure before generating the plan.`,
    );
    dom.projectNameInput.value = projectName;
    dom.costMetricInput.value = state.costMetric.name ?? "";
    dom.costMetricHelp.textContent =
      state.costMetric.name === null
        ? `ZIP CostMetricId ${String(state.costMetric.id ?? "missing")} is not recognized; the live source project will be used if it is accessible.`
        : `${state.costMetric.name} — automatically reused from ZIP CostMetricId ${String(state.costMetric.id)}.`;
    dom.metricGrid.replaceChildren(
      createMetric(sourceCount(["workItems", "tickets", "workItemCount"], state.workItems.length), "Work items"),
      createMetric(sourceCount(["boards", "boardCount"], state.boards.length), "Boards"),
      createMetric(sourceCount(["milestones", "milestoneCount"], state.milestones.length), "Milestones"),
      createMetric(sourceCount(["users", "projectUsers", "userCount"], state.users.length), "Project users"),
    );

    fillBulkStages();
    renderMilestones();
    renderBoards();
    renderPeople();
    renderTable();
    const hasNerdHerd = state.boards.some((board) => normalizedName(board.sourceName) === "nerd herd");
    const hasPlanned = state.stages.some((stage) => normalizedName(stage.name) === "planned");
    dom.recipeCard.hidden = !(hasNerdHerd && hasPlanned);
  }

  function fillBulkStages() {
    const previous = dom.bulkStageSelect.value;
    dom.bulkStageSelect.replaceChildren();
    if (state.stages.length === 0) {
      const option = new Option("No stages available", "");
      dom.bulkStageSelect.append(option);
      dom.bulkStageSelect.disabled = true;
      dom.applyStageButton.disabled = true;
      return;
    }
    for (const stage of state.stages) {
      dom.bulkStageSelect.append(new Option(stage.name, String(stage.id)));
    }
    const planned = state.stages.find((stage) => normalizedName(stage.name) === "planned");
    dom.bulkStageSelect.value =
      state.stages.some((stage) => String(stage.id) === previous)
        ? previous
        : String(planned?.id ?? state.stages[0].id);
    dom.bulkStageSelect.disabled = false;
    dom.applyStageButton.disabled = false;
  }

  function boardIsIncluded(boardId) {
    if (boardId === null) return true;
    return state.boards.find((board) => board.id === boardId)?.included !== false;
  }

  function boardWorkItemCount(boardId) {
    return state.workItems.filter((item) => item.boardId === boardId).length;
  }

  function renderMilestones() {
    dom.milestoneList.replaceChildren();
    for (const milestone of state.milestones) {
      const row = document.createElement("div");
      row.className = "structure-editor";
      const source = document.createElement("span");
      source.className = "board-source-name";
      source.textContent = `#${String(milestone.id)} · Source: ${milestone.sourceName}`;
      const label = document.createElement("label");
      label.className = "visually-hidden";
      label.htmlFor = `milestone-name-${String(milestone.id)}`;
      label.textContent = `New name for milestone ${milestone.sourceName}`;
      const input = document.createElement("input");
      input.id = `milestone-name-${String(milestone.id)}`;
      input.className = "board-name-input";
      input.type = "text";
      input.required = true;
      input.value = milestone.name;
      input.setAttribute("aria-label", `New name for source milestone ${milestone.sourceName}`);
      input.addEventListener("input", () => {
        milestone.name = input.value;
        input.setAttribute("aria-invalid", String(input.value.trim() === ""));
      });
      row.append(source, label, input);
      dom.milestoneList.append(row);
    }
    if (state.milestones.length === 0) {
      const empty = document.createElement("p");
      empty.className = "structure-empty";
      empty.textContent = "No milestones in this export.";
      dom.milestoneList.append(empty);
    }
    dom.milestoneCountBadge.textContent = String(state.milestones.length);
  }

  function renderPeople() {
    dom.peopleList.replaceChildren();
    for (const user of state.users) {
      const row = document.createElement("label");
      row.className = "person-toggle";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = user.included;
      checkbox.setAttribute("aria-label", `Add ${user.fullName || user.username} to the destination project`);
      checkbox.addEventListener("change", () => {
        user.included = checkbox.checked;
        renderPeople();
        renderSelectionSummary();
      });
      const identity = document.createElement("span");
      identity.className = "person-identity";
      const name = document.createElement("strong");
      name.textContent = user.fullName || user.username;
      const detail = document.createElement("small");
      detail.textContent = `@${user.username}${user.isAdmin ? " · source admin" : ""}${user.isActive ? "" : " · inactive"}`;
      identity.append(name, detail);
      row.append(checkbox, identity);
      dom.peopleList.append(row);
    }
    if (state.users.length === 0) {
      const empty = document.createElement("p");
      empty.className = "structure-empty";
      empty.textContent = "No project users in this export.";
      dom.peopleList.append(empty);
    }
    const selected = state.users.filter((user) => user.included).length;
    dom.peopleCountBadge.textContent = `${String(selected)}/${String(state.users.length)}`;
    if (selected === 0) state.includeAssignments = false;
    dom.restoreAssignmentsCheckbox.checked = state.includeAssignments;
    dom.restoreAssignmentsCheckbox.disabled = selected === 0;
    dom.assignmentPolicyHelp.textContent =
      selected === 0
        ? "Select at least one person before assignment restoration can be enabled. Tickets will be unassigned."
        : state.includeAssignments
          ? "Assignments will be restored only for the selected people."
          : "Off: every imported ticket will be unassigned, even though selected people are added to the project.";
  }

  function renderBoards() {
    dom.boardList.replaceChildren();
    for (const board of state.boards) {
      const row = document.createElement("div");
      row.className = "board-toggle board-editor";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.id = `include-board-${String(board.id)}`;
      checkbox.checked = board.included;
      checkbox.setAttribute("aria-label", `Include source board ${board.sourceName}`);
      checkbox.addEventListener("change", () => {
        board.included = checkbox.checked;
        for (const item of state.workItems) {
          if (item.boardId === board.id) item.included = checkbox.checked;
        }
        renderBoards();
        renderTable();
      });
      const details = document.createElement("div");
      details.className = "board-editor-details";
      const source = document.createElement("span");
      source.className = "board-source-name";
      source.textContent = `#${String(board.id)} · Source: ${board.sourceName}`;
      const nameLabel = document.createElement("label");
      nameLabel.className = "structure-field-label";
      nameLabel.htmlFor = `board-name-${String(board.id)}`;
      nameLabel.textContent = "Destination board name";
      const nameInput = document.createElement("input");
      nameInput.id = `board-name-${String(board.id)}`;
      nameInput.className = "board-name-input";
      nameInput.type = "text";
      nameInput.required = true;
      nameInput.autocomplete = "off";
      nameInput.spellcheck = false;
      nameInput.value = board.name;
      nameInput.setAttribute("aria-label", `New name for source board ${board.sourceName}`);
      nameInput.addEventListener("input", () => {
        board.name = nameInput.value;
        nameInput.setAttribute("aria-invalid", String(nameInput.value.trim() === ""));
        for (const item of state.workItems) {
          if (item.boardId === board.id) item.boardName = board.name;
        }
        renderTable();
      });
      details.append(source, nameLabel, nameInput);
      const count = document.createElement("span");
      count.className = "board-ticket-count";
      const ticketCount = boardWorkItemCount(board.id);
      count.textContent = `${String(ticketCount)} ${ticketCount === 1 ? "ticket" : "tickets"}`;
      row.append(checkbox, details, count);
      dom.boardList.append(row);
    }

    const backlogCount = boardWorkItemCount(null);
    if (backlogCount > 0) {
      const note = document.createElement("div");
      note.className = "board-toggle";
      const marker = document.createElement("span");
      marker.className = "ticket-id";
      marker.textContent = "—";
      const name = document.createElement("span");
      name.className = "board-name";
      name.textContent = "Backlog";
      const count = document.createElement("span");
      count.className = "board-ticket-count";
      count.textContent = `${String(backlogCount)} ${backlogCount === 1 ? "ticket" : "tickets"}`;
      note.append(marker, name, count);
      dom.boardList.append(note);
    }
    const includedBoards = state.boards.filter((board) => board.included).length;
    dom.boardCountBadge.textContent = `${String(includedBoards)}/${String(state.boards.length)}`;
  }

  function makeRowSelect(options, selectedId, label, onChange) {
    const select = document.createElement("select");
    select.className = "row-control";
    select.setAttribute("aria-label", label);
    const optionIds = new Set();
    for (const option of options) {
      select.append(new Option(option.name, String(option.id)));
      optionIds.add(option.id);
    }
    if (selectedId !== null && !optionIds.has(selectedId)) {
      select.append(new Option(`ID ${String(selectedId)}`, String(selectedId)));
    }
    if (selectedId !== null) select.value = String(selectedId);
    select.addEventListener("change", () => onChange(asNumber(select.value)));
    return select;
  }

  function boardOptions(selectedId) {
    const options = [{ id: "backlog", name: "Backlog" }];
    for (const board of state.boards) options.push({ id: String(board.id), name: board.name });
    if (selectedId !== null && !state.boards.some((board) => board.id === selectedId)) {
      options.push({ id: String(selectedId), name: `Board ${String(selectedId)}` });
    }
    return options;
  }

  function visibleItems() {
    if (!state.search) return state.workItems;
    return state.workItems.filter((item) =>
      [
        item.id,
        item.title,
        item.boardName,
        item.stageName,
        item.categoryName,
        item.priorityName,
      ].some((value) => normalizedName(value).includes(state.search)),
    );
  }

  function renderTable() {
    const items = visibleItems();
    dom.ticketTableBody.replaceChildren();
    for (const item of items) {
      const row = document.createElement("tr");
      row.classList.toggle("is-excluded", !item.included);

      const includeCell = document.createElement("td");
      includeCell.className = "include-column";
      const checkbox = document.createElement("input");
      checkbox.className = "ticket-check";
      checkbox.type = "checkbox";
      checkbox.checked = item.included;
      checkbox.disabled = !boardIsIncluded(item.boardId);
      checkbox.setAttribute("aria-label", `Include work item ${String(item.id)}: ${item.title}`);
      checkbox.addEventListener("change", () => {
        item.included = checkbox.checked;
        renderTable();
      });
      includeCell.append(checkbox);

      const idCell = document.createElement("td");
      const id = document.createElement("span");
      id.className = "ticket-id";
      id.textContent = `#${String(item.id)}`;
      idCell.append(id);

      const titleCell = document.createElement("td");
      const titleInput = document.createElement("input");
      titleInput.className = "row-control title-control";
      titleInput.type = "text";
      titleInput.value = item.title;
      titleInput.setAttribute("aria-label", `Title for work item ${String(item.id)}`);
      titleInput.addEventListener("change", () => {
        item.title = titleInput.value;
      });
      titleCell.append(titleInput);

      const boardCell = document.createElement("td");
      const boardSelect = document.createElement("select");
      boardSelect.className = "row-control";
      boardSelect.setAttribute("aria-label", `Board for work item ${String(item.id)}`);
      for (const option of boardOptions(item.boardId)) {
        boardSelect.append(new Option(option.name, option.id));
      }
      boardSelect.value = item.boardId === null ? "backlog" : String(item.boardId);
      boardSelect.addEventListener("change", () => {
        item.boardId = boardSelect.value === "backlog" ? null : asNumber(boardSelect.value);
        item.boardName = item.boardId === null ? "Backlog" : state.boards.find((board) => board.id === item.boardId)?.name ?? `Board ${String(item.boardId)}`;
        if (!boardIsIncluded(item.boardId)) item.included = false;
        renderBoards();
        renderTable();
      });
      boardCell.append(boardSelect);

      const stageCell = document.createElement("td");
      stageCell.append(
        makeRowSelect(state.stages, item.stageId, `Stage for work item ${String(item.id)}`, (idValue) => {
          item.stageId = idValue;
          item.stageName = state.stages.find((stage) => stage.id === idValue)?.name ?? `Stage ${String(idValue)}`;
        }),
      );

      const categoryCell = document.createElement("td");
      categoryCell.append(
        makeRowSelect(
          state.categories,
          item.categoryId,
          `Category for work item ${String(item.id)}`,
          (idValue) => {
            item.categoryId = idValue;
            item.categoryName = state.categories.find((category) => category.id === idValue)?.name ?? `Category ${String(idValue)}`;
          },
        ),
      );

      const priorityCell = document.createElement("td");
      priorityCell.append(
        makeRowSelect(
          state.priorities,
          item.importanceLevelId,
          `Priority for work item ${String(item.id)}`,
          (idValue) => {
            item.importanceLevelId = idValue;
            item.priorityName = state.priorities.find((priority) => priority.id === idValue)?.name ?? `Priority ${String(idValue)}`;
          },
        ),
      );

      const actionsCell = document.createElement("td");
      const editButton = document.createElement("button");
      editButton.className = "edit-button";
      editButton.type = "button";
      editButton.textContent = "⋯";
      editButton.setAttribute("aria-label", `Edit description and cost for work item ${String(item.id)}`);
      editButton.addEventListener("click", () => openEditor(item.id));
      actionsCell.append(editButton);

      row.append(
        includeCell,
        idCell,
        titleCell,
        boardCell,
        stageCell,
        categoryCell,
        priorityCell,
        actionsCell,
      );
      dom.ticketTableBody.append(row);
    }

    dom.emptyTable.hidden = items.length > 0;
    dom.visibleCount.textContent = `Showing ${String(items.length)} of ${String(state.workItems.length)} work items`;
    renderSelectionSummary();
  }

  function renderSelectionSummary() {
    const includedItems = state.workItems.filter((item) => item.included);
    const includedBoards = state.boards.filter((board) => board.included);
    const includedPeople = state.users.filter((user) => user.included);
    dom.selectionCount.textContent = `${String(includedItems.length)} of ${String(state.workItems.length)} included`;
    dom.generateSummary.textContent =
      includedItems.length === 0
        ? "Select at least one work item"
        : `${String(includedItems.length)} work items ready`;
    dom.generateDetail.textContent =
      `${String(includedBoards.length)} board${includedBoards.length === 1 ? "" : "s"} · ` +
      `${String(includedPeople.length)} ${includedPeople.length === 1 ? "person" : "people"} selected · ` +
      `${state.includeAssignments ? "assignments restored" : "tickets unassigned"}`;
    dom.generatePlanButton.disabled = includedItems.length === 0;
  }

  function parseIdSpecification(value) {
    const source = value.trim();
    if (source === "") throw new Error("Enter at least one ticket ID or range, such as 1-20.");
    const intervals = [];
    let requestedCount = 0;
    for (const rawPart of source.split(",")) {
      const part = rawPart.trim();
      let start;
      let end;
      if (/^\d+$/u.test(part)) {
        start = Number(part);
        end = start;
      } else {
        const match = /^(\d+)\s*-\s*(\d+)$/u.exec(part);
        if (!match) throw new Error(`“${part || rawPart}” is not a valid ticket ID or range.`);
        start = Number(match[1]);
        end = Number(match[2]);
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= 0) {
        throw new Error("Ticket IDs must be positive safe integers.");
      }
      if (end < start) throw new Error(`Range ${String(start)}-${String(end)} must run from low to high.`);
      requestedCount += end - start + 1;
      if (requestedCount > 100000) throw new Error("That ticket selection is too large. Narrow the ranges and try again.");
      intervals.push([start, end]);
    }
    return intervals;
  }

  function applyIdFilter(showMessage = true) {
    try {
      const intervals = parseIdSpecification(dom.ticketIdFilter.value);
      let count = 0;
      for (const item of state.workItems) {
        const matches = intervals.some(([start, end]) => item.id >= start && item.id <= end);
        item.included = matches && boardIsIncluded(item.boardId);
        if (item.included) count += 1;
      }
      renderTable();
      if (showMessage) showToast(`${String(count)} matching work item${count === 1 ? "" : "s"} included.`);
      return true;
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The ticket ID filter is invalid.", true);
      dom.ticketIdFilter.focus();
      return false;
    }
  }

  function applyBulkStage(showMessage = true) {
    const id = itemId(dom.bulkStageSelect.value);
    const stage = state.stages.find((option) => option.id === id);
    if (!stage) {
      showToast("Choose a valid destination stage.", true);
      return false;
    }
    let count = 0;
    for (const item of state.workItems) {
      if (!item.included) continue;
      item.stageId = stage.id;
      item.stageName = stage.name;
      count += 1;
    }
    renderTable();
    if (showMessage) showToast(`${String(count)} included ticket${count === 1 ? "" : "s"} set to ${stage.name}.`);
    return true;
  }

  function applyRequestedRecipe() {
    const nerdHerd = state.boards.find((board) => normalizedName(board.sourceName) === "nerd herd");
    const planned = state.stages.find((stage) => normalizedName(stage.name) === "planned");
    if (!nerdHerd || !planned) {
      showToast("This export does not contain both Nerd Herd and Planned.", true);
      return;
    }
    nerdHerd.included = false;
    for (const item of state.workItems) {
      if (item.boardId === nerdHerd.id) item.included = false;
    }
    dom.ticketIdFilter.value = "1-20";
    dom.bulkStageSelect.value = String(planned.id);
    applyIdFilter(false);
    applyBulkStage(false);
    renderBoards();
    renderTable();
    showToast("Applied: Nerd Herd excluded, IDs 1–20 retained, all set to Planned.");
  }

  function openEditor(id) {
    const item = state.workItems.find((candidate) => candidate.id === id);
    if (!item) return;
    state.editingId = id;
    dom.editTicketId.textContent = `Work item #${String(id)}`;
    dom.editTitle.value = item.title;
    dom.editDescription.value = item.description;
    dom.editEstimatedCost.value = String(item.estimatedCost);
    dom.editDialog.showModal();
    dom.editTitle.focus();
  }

  function closeEditor() {
    state.editingId = null;
    dom.editDialog.close();
  }

  function saveEditor(event) {
    event.preventDefault();
    const item = state.workItems.find((candidate) => candidate.id === state.editingId);
    if (!item) return closeEditor();
    const cost = Number(dom.editEstimatedCost.value);
    if (!Number.isFinite(cost) || cost < 0) {
      showToast("Estimated cost must be zero or a positive number.", true);
      dom.editEstimatedCost.focus();
      return;
    }
    item.title = dom.editTitle.value;
    item.description = dom.editDescription.value;
    item.estimatedCost = cost;
    closeEditor();
    renderTable();
    showToast(`Saved work item #${String(item.id)}.`);
  }

  function boardPayload(board) {
    return {
      ...board.sourceRow,
      id: board.id,
      included: board.included,
      name: board.name,
      description: board.description,
      info: board.info,
      milestoneId: board.milestoneId,
    };
  }

  function milestonePayload(milestone) {
    return {
      id: milestone.id,
      name: milestone.name,
    };
  }

  function userPayload(user) {
    return {
      id: user.id,
      included: user.included,
    };
  }

  function projectPayload() {
    return {
      name: dom.projectNameInput.value.trim(),
      description: stringValue(state.project?.description),
      info: stringValue(state.project?.info),
    };
  }

  function costMetricPayload() {
    return dom.costMetricInput.value.trim();
  }

  function workItemPayload(item) {
    return {
      ...item.sourceRow,
      id: item.id,
      included: item.included,
      title: item.title,
      description: item.description,
      boardId: item.boardId,
      stageId: item.stageId,
      categoryId: item.categoryId,
      importanceLevelId: item.importanceLevelId,
      estimatedCost: item.estimatedCost,
    };
  }

  function setGenerateBusy(busy) {
    dom.generatePlanButton.disabled = busy || state.workItems.every((item) => !item.included);
    dom.generatePlanButton.textContent = busy ? "Generating plan…" : "Generate import plan";
    dom.generatePlanButton.setAttribute("aria-busy", String(busy));
  }

  async function generatePlan() {
    const includedItems = state.workItems.filter((item) => item.included);
    if (includedItems.length === 0) {
      showToast("Include at least one ticket before generating the plan.", true);
      return;
    }
    const project = projectPayload();
    if (project.name === "") {
      showToast("Enter a name for the new HacknPlan project.", true);
      dom.projectNameInput.focus();
      return;
    }
    const unnamedBoard = state.boards.find((board) => board.included && board.name.trim() === "");
    if (unnamedBoard) {
      showToast(`Enter a name for included board #${String(unnamedBoard.id)}.`, true);
      document.getElementById(`board-name-${String(unnamedBoard.id)}`)?.focus();
      return;
    }
    const unnamedMilestone = state.milestones.find((milestone) => milestone.name.trim() === "");
    if (unnamedMilestone) {
      showToast(`Enter a name for milestone #${String(unnamedMilestone.id)}.`, true);
      document.getElementById(`milestone-name-${String(unnamedMilestone.id)}`)?.focus();
      return;
    }
    const inviteUsers = state.users.some((user) => user.included);
    setGenerateBusy(true);
    try {
      const response = await fetch("/api/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: state.sessionId,
          project,
          milestones: state.milestones.map(milestonePayload),
          boards: state.boards.map(boardPayload),
          users: state.users.map(userPayload),
          workItems: state.workItems.map(workItemPayload),
          inviteUsers,
          includeAssignments: state.includeAssignments,
          costMetric: costMetricPayload(),
        }),
      });
      if (!response.ok) throw new Error(await errorFromResponse(response));
      const result = await response.json();
      state.project = { ...state.project, ...project };
      showCompletion(result);
    } catch (error) {
      showToast(error instanceof Error ? error.message : "The plan could not be generated.", true);
    } finally {
      setGenerateBusy(false);
    }
  }

  function completionStat(value, label) {
    const card = document.createElement("div");
    card.className = "completion-stat";
    const count = document.createElement("strong");
    count.textContent = String(value);
    const caption = document.createElement("span");
    caption.textContent = label;
    card.append(count, caption);
    return card;
  }

  function showCompletion(result) {
    const includedItems = state.workItems.filter((item) => item.included);
    const includedBoards = state.boards.filter((board) => board.included);
    const includedPeople = state.users.filter((user) => user.included);
    const uniqueStages = new Set(includedItems.map((item) => item.stageId));
    const projectName = nameFrom(state.project?.name, "The new project");
    state.planResult = result;
    state.execution = normalizeExecutionConfiguration(result?.execution, projectName);
    state.executionStatusUrl = null;
    state.executionActive = false;
    state.executionTerminal = null;
    state.executionEvents = [];
    clearExecutionPolling();
    dom.executionProgress.hidden = true;
    dom.executionEvents.replaceChildren();
    dom.executionResult.replaceChildren();
    dom.executionResult.hidden = true;
    dom.executionProgressBar.value = 0;
    dom.executionStatusPill.removeAttribute("data-status");
    const resumesExistingProject = state.execution?.action === "resume";
    dom.completionCopy.textContent = resumesExistingProject
      ? `${projectName} has been shaped into a reviewable local plan. A compatible saved state will resume destination project #${String(state.execution.destinationProjectId)} after separate confirmation.`
      : `${projectName} has been shaped into a reviewable local plan. Downloading stays local; ` +
        "the separately confirmed action below creates real HacknPlan data.";
    dom.completionStats.replaceChildren(
      completionStat(includedItems.length, "Work items retained"),
      completionStat(includedBoards.length, "Boards retained"),
      completionStat(includedPeople.length, "People selected"),
      completionStat(uniqueStages.size, "Stages represented"),
    );
    if (
      typeof result?.planDownloadUrl !== "string" ||
      result.planDownloadUrl.trim() === "" ||
      typeof result?.manifestDownloadUrl !== "string" ||
      result.manifestDownloadUrl.trim() === ""
    ) {
      throw new Error("The server generated the files but did not return both download links.");
    }
    dom.downloadPlanLink.href = result.planDownloadUrl;
    dom.downloadManifestLink.href = result.manifestDownloadUrl;
    renderExecutionPanel();
    setView("complete");
    dom.completionView.focus?.();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function normalizeExecutionConfiguration(value, fallbackProjectName) {
    if (!value || typeof value !== "object") return null;
    const revision = firstDefined(value.planRevision, value.revision);
    const actionToken = firstDefined(value.actionToken, value.executionToken);
    return {
      apiKeyConfigured: value.apiKeyConfigured === true,
      action:
        value.action === "resume" || value.action === "resume-project"
          ? "resume"
          : "create",
      projectName: nameFrom(value.projectName, fallbackProjectName),
      destinationProjectId: itemId(value.destinationProjectId),
      planRevision:
        typeof revision === "string" || typeof revision === "number" ? revision : null,
      actionToken: typeof actionToken === "string" && actionToken !== "" ? actionToken : null,
      costMetric:
        typeof value.costMetric === "string" && value.costMetric.trim() !== ""
          ? value.costMetric.trim()
          : null,
      inviteUsers: value.inviteUsers === true,
      selectedPeople: Number.isSafeInteger(value.selectedPeople)
        ? value.selectedPeople
        : state.users.filter((user) => user.included).length,
      includeAssignments: value.includeAssignments === true,
    };
  }

  function executionCanStart() {
    return (
      state.execution !== null &&
      state.execution.apiKeyConfigured &&
      state.execution.planRevision !== null &&
      state.execution.actionToken !== null &&
      (state.execution.action !== "resume" || state.execution.destinationProjectId !== null) &&
      !state.executionActive &&
      state.executionTerminal !== "succeeded" &&
      state.executionTerminal !== "unknown"
    );
  }

  function renderExecutionPanel() {
    const projectName = state.execution?.projectName ?? nameFrom(state.project?.name, "New project");
    const resumesExistingProject = state.execution?.action === "resume";
    const destinationProjectId = state.execution?.destinationProjectId ?? null;
    const includedBoards = state.boards.filter((board) => board.included);
    const includedItems = state.workItems.filter((item) => item.included);
    const includedPeople = state.users.filter((user) => user.included);
    dom.executionTarget.replaceChildren();
    const targetName = document.createElement("strong");
    targetName.textContent = projectName;
    const targetDetail = document.createElement("span");
    const costMetric = state.execution?.costMetric ?? null;
    targetDetail.textContent =
      `${String(includedBoards.length)} board${includedBoards.length === 1 ? "" : "s"} · ${String(includedItems.length)} work item${includedItems.length === 1 ? "" : "s"}` +
      ` · ${String(includedPeople.length)} ${includedPeople.length === 1 ? "person" : "people"}` +
      ` · ${state.execution?.includeAssignments === true ? "assignments restored" : "tickets unassigned"}` +
      (costMetric === null ? "" : ` · cost metric ${costMetric}`);
    dom.executionTarget.append(targetName, targetDetail);

    dom.executionBoards.replaceChildren();
    for (const board of includedBoards) {
      const pill = document.createElement("span");
      pill.textContent = board.name;
      pill.title = `Source board #${String(board.id)}: ${board.sourceName}`;
      dom.executionBoards.append(pill);
    }

    dom.executionHeading.textContent = resumesExistingProject
      ? `Resume import into project #${String(destinationProjectId)}`
      : "Create this project in HacknPlan";
    dom.executionDangerBadge.textContent = resumesExistingProject ? "Modifies data" : "Creates data";
    dom.executionDescription.textContent = resumesExistingProject
      ? `Execution continues the saved import into confirmed destination project #${String(destinationProjectId)}. Completed work is reused instead of creating another project.${includedPeople.length > 0 ? " Selected people may be invited." : ""}`
      : `Execution creates a new project, milestones, boards, and selected work items.${includedPeople.length > 0 ? " Selected people are reused or invited when HacknPlan provides their email." : " No source people will be added."} If an interrupted run is retried, the importer resumes from its saved state instead of starting over.`;

    if (state.execution === null) {
      dom.executionAvailability.textContent =
        "Execution is not available from this running server. The plan and manifest can still be downloaded and run with the CLI.";
    } else if (!state.execution.apiKeyConfigured) {
      dom.executionAvailability.textContent =
        "Execution is disabled because HACKNPLAN_API_KEY is not configured. Add it to .env, restart npm run ui, then regenerate this plan.";
    } else if (state.execution.planRevision === null || state.execution.actionToken === null) {
      dom.executionAvailability.textContent =
        "Execution is unavailable because this plan has no server-issued execution revision. Regenerate the plan after restarting the UI server.";
    } else if (state.executionActive) {
      dom.executionAvailability.textContent =
        "Import in progress. Keep this local server running; progress and resume state are saved as work completes.";
    } else if (state.executionTerminal === "succeeded") {
      dom.executionAvailability.textContent =
        "Import finished and verification results are shown below. This plan cannot be executed again from this page.";
    } else if (state.executionTerminal === "unknown") {
      dom.executionAvailability.textContent =
        "The start request had an unknown outcome. Do not start another import; inspect HacknPlan and the local reports/state first.";
    } else if (state.executionTerminal === "failed" || state.executionTerminal === "blocked") {
      dom.executionAvailability.textContent =
        "The previous attempt stopped. Retrying this exact plan uses its saved state and resumes completed work.";
    } else {
      dom.executionAvailability.textContent =
        resumesExistingProject
          ? `API key detected. You will confirm resuming destination project #${String(destinationProjectId)} before any write is requested.`
          : "API key detected. You will review the exact name and counts, then type the project name before any write is requested.";
    }

    dom.executePlanButton.disabled = !executionCanStart();
    dom.executePlanButton.textContent =
      state.executionTerminal === "succeeded"
        ? "Import complete"
        : state.executionTerminal === "unknown"
          ? "Inspect before retrying"
        : state.executionTerminal === "failed" || state.executionTerminal === "blocked"
          ? "Retry / resume import"
          : state.executionActive
            ? "Import in progress…"
            : resumesExistingProject
              ? "Resume project import"
              : "Create project in HacknPlan";
    // The server freezes a plan after any execution attempt so persisted
    // resume state can never be paired with newly shaped data. A failed or
    // blocked attempt may retry this exact revision, but editing requires a
    // fresh ZIP upload/session.
    dom.returnToPlanButton.disabled =
      state.executionActive || state.executionTerminal !== null;
  }

  function openExecuteDialog() {
    if (!executionCanStart()) return;
    const projectName = state.execution.projectName;
    const boardCount = state.boards.filter((board) => board.included).length;
    const workItemCount = state.workItems.filter((item) => item.included).length;
    const peopleCount = state.users.filter((user) => user.included).length;
    const resumesExistingProject = state.execution.action === "resume";
    const destinationProjectId = state.execution.destinationProjectId;
    dom.confirmProjectSummary.textContent = projectName;
    dom.confirmBoardSummary.textContent = String(boardCount);
    dom.confirmWorkItemSummary.textContent = String(workItemCount);
    dom.confirmPeopleSummary.textContent = String(peopleCount);
    dom.confirmAssignmentSummary.textContent =
      state.execution.includeAssignments ? "Restore selected people" : "None — tickets unassigned";
    dom.confirmProjectName.value = "";
    dom.confirmAcknowledgement.checked = false;
    dom.executeDialogError.hidden = true;
    dom.executeDialogError.textContent = "";
    dom.executeDialogHeading.textContent = resumesExistingProject
      ? "Confirm project resume"
      : "Confirm project creation";
    dom.executeDangerTitle.textContent = resumesExistingProject
      ? "This resumes writing real data and has no automatic cleanup."
      : "This creates real data and has no automatic cleanup.";
    dom.executeDangerDescription.textContent = resumesExistingProject
      ? `The importer will continue into confirmed destination project #${String(destinationProjectId)} and reuse completed work from its saved state.${peopleCount > 0 ? " Selected people may receive project invitations." : ""}`
      : `The importer never deletes destination data or rolls back a partially completed run.${peopleCount > 0 ? " Selected people may receive project invitations." : ""} A retry uses the same saved state and may resume an existing destination project.`;
    dom.confirmProjectTerm.textContent = resumesExistingProject
      ? `Existing project #${String(destinationProjectId)}`
      : "New project";
    dom.confirmAcknowledgementText.textContent = resumesExistingProject
      ? `I understand this resumes writing data to HacknPlan project #${String(destinationProjectId)} and does not automatically remove it.`
      : "I understand this creates real HacknPlan data and does not automatically remove it.";
    updateExecuteConfirmation();
    dom.confirmExecuteButton.textContent =
      resumesExistingProject ||
      state.executionTerminal === "failed" ||
      state.executionTerminal === "blocked"
        ? "Resume project import"
        : "Create project and import";
    dom.executeDialog.showModal();
    dom.confirmProjectName.focus();
  }

  function closeExecuteDialog() {
    if (dom.confirmExecuteButton.getAttribute("aria-busy") === "true") return;
    dom.executeDialog.close();
  }

  function updateExecuteConfirmation() {
    const expected = state.execution?.projectName ?? "";
    const exactName = dom.confirmProjectName.value.trim() === expected.trim();
    dom.confirmProjectName.setAttribute(
      "aria-invalid",
      String(dom.confirmProjectName.value.length > 0 && !exactName),
    );
    dom.confirmExecuteButton.disabled = !(exactName && dom.confirmAcknowledgement.checked);
  }

  function setExecuteSubmitting(submitting) {
    dom.confirmExecuteButton.setAttribute("aria-busy", String(submitting));
    dom.confirmExecuteButton.disabled = submitting || !dom.confirmAcknowledgement.checked;
    dom.cancelExecuteButton.disabled = submitting;
    dom.closeExecuteDialogButton.disabled = submitting;
    dom.confirmProjectName.disabled = submitting;
    dom.confirmAcknowledgement.disabled = submitting;
  }

  async function executePlan(event) {
    event.preventDefault();
    if (!executionCanStart()) return;
    const projectName = state.execution.projectName;
    if (
      dom.confirmProjectName.value.trim() !== projectName.trim() ||
      !dom.confirmAcknowledgement.checked
    ) {
      updateExecuteConfirmation();
      return;
    }
    setExecuteSubmitting(true);
    state.executionActive = true;
    renderExecutionPanel();
    let response;
    try {
      response = await fetch("/api/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId: state.sessionId,
          planRevision: state.execution.planRevision,
          executionToken: state.execution.actionToken,
          confirmation:
            state.execution.action === "resume"
              ? {
                  resumeProject: true,
                  projectName,
                  destinationProjectId: state.execution.destinationProjectId,
                }
              : { createProject: true, projectName },
        }),
      });
    } catch {
      executionStartUnknown(
        "The browser lost contact while starting execution, so its outcome is unknown. Do not submit again until you inspect HacknPlan and local state.",
      );
      setExecuteSubmitting(false);
      dom.executeDialog.close();
      return;
    }

    if (!response.ok) {
      const message = await errorFromResponse(response);
      if (response.status >= 500) {
        executionStartUnknown(
          `${message}. The server returned an uncertain result; do not submit another import until you inspect HacknPlan and local state.`,
        );
        setExecuteSubmitting(false);
        dom.executeDialog.close();
        return;
      }
      state.executionActive = false;
      setExecuteSubmitting(false);
      renderExecutionPanel();
      dom.executeDialogError.textContent = message;
      dom.executeDialogError.hidden = false;
      return;
    }

    let started;
    try {
      started = await response.json();
      state.executionStatusUrl = localStatusUrl(started?.statusUrl);
    } catch {
      executionStartUnknown(
        "The server accepted execution but did not return a usable local status URL. Do not submit this plan again; inspect HacknPlan and local state.",
      );
      setExecuteSubmitting(false);
      dom.executeDialog.close();
      return;
    }
    setExecuteSubmitting(false);
    dom.executeDialog.close();
    dom.executionProgress.hidden = false;
    dom.executionProgressHeading.textContent = "Import starting";
    dom.executionStatusPill.textContent = "Queued";
    dom.executionStatusMessage.textContent = "The server accepted the plan and is preparing its live safety checks.";
    dom.executionProgressBar.removeAttribute("value");
    renderExecutionPanel();
    await pollExecutionStatus();
  }

  function localStatusUrl(value) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new Error("Execution status URL is missing");
    }
    const url = new URL(value, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) {
      throw new Error("Execution status URL is not local");
    }
    return `${url.pathname}${url.search}`;
  }

  function executionStartUnknown(message) {
    state.executionActive = false;
    state.executionTerminal = "unknown";
    dom.executionProgress.hidden = false;
    dom.executionProgressHeading.textContent = "Start outcome unknown";
    dom.executionStatusPill.textContent = "Inspect first";
    dom.executionStatusPill.dataset.status = "unknown";
    dom.executionStatusMessage.textContent = message;
    dom.executionProgressBar.removeAttribute("value");
    renderExecutionPanel();
  }

  function clearExecutionPolling() {
    if (state.executionPollTimer !== null) {
      window.clearTimeout(state.executionPollTimer);
      state.executionPollTimer = null;
    }
  }

  function scheduleExecutionPoll(delay = 1500) {
    clearExecutionPolling();
    if (!state.executionActive || state.executionStatusUrl === null) return;
    state.executionPollTimer = window.setTimeout(() => {
      void pollExecutionStatus();
    }, delay);
  }

  async function pollExecutionStatus() {
    if (!state.executionActive || state.executionStatusUrl === null) return;
    let response;
    try {
      response = await fetch(state.executionStatusUrl, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (!response.ok) throw new Error(await errorFromResponse(response));
      renderExecutionStatus(await response.json());
    } catch (error) {
      dom.executionStatusMessage.textContent =
        `${error instanceof Error ? error.message : "Unable to read execution status."} The server may still be importing; status will be checked again.`;
      scheduleExecutionPoll(3000);
    }
  }

  function normalizedJob(payload) {
    if (!payload || typeof payload !== "object") return {};
    if (payload.job && typeof payload.job === "object") return payload.job;
    if (payload.execution && typeof payload.execution === "object") return payload.execution;
    return payload;
  }

  function executionStatusName(job) {
    const value = String(firstDefined(job.status, job.state, "running")).trim().toLowerCase();
    if (["success", "succeeded", "complete", "completed"].includes(value)) return "succeeded";
    if (["failure", "failed", "error"].includes(value)) return "failed";
    if (value === "blocked") return "blocked";
    return value || "running";
  }

  function progressValue(job, status) {
    if (status === "succeeded") return 100;
    const progressEvents = Array.isArray(job.progress) ? job.progress : [];
    const progress =
      [...progressEvents].reverse().find((event) => event?.level === "progress") ??
      (job.progress && typeof job.progress === "object" ? job.progress : job);
    const completed = Number(firstDefined(progress.completed, progress.current));
    const total = Number(progress.total);
    if (!Number.isFinite(completed) || !Number.isFinite(total) || total <= 0) return null;
    return Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
  }

  function formatExecutionEvent(event) {
    if (typeof event === "string") return event;
    if (!event || typeof event !== "object") return "Import activity updated";
    const phase = stringValue(firstDefined(event.phase, event.section), "import").replaceAll("-", " ");
    const operation = stringValue(firstDefined(event.operation, event.message), "updated");
    const completed = Number(firstDefined(event.completed, event.current));
    const total = Number(event.total);
    const count = Number.isFinite(completed) && Number.isFinite(total)
      ? ` ${String(completed)}/${String(total)}`
      : "";
    const source = firstDefined(event.sourceId, event.sourceID);
    return `${phase}: ${operation}${count}${source === undefined ? "" : ` · source ${String(source)}`}`;
  }

  function appendExecutionEvents(job) {
    const progress = job.progress && typeof job.progress === "object" ? job.progress : {};
    const values = firstDefined(job.events, Array.isArray(job.progress) ? job.progress : progress.events, job.history);
    const incoming = Array.isArray(values) ? [...values] : [];
    if (incoming.length === 0 && (progress.phase || job.phase)) incoming.push(progress.phase ? progress : job);
    for (const value of incoming) {
      const text = formatExecutionEvent(value);
      if (!state.executionEvents.includes(text)) state.executionEvents.push(text);
    }
    state.executionEvents = state.executionEvents.slice(-12);
    dom.executionEvents.replaceChildren();
    for (const text of state.executionEvents) {
      const item = document.createElement("li");
      item.textContent = text;
      dom.executionEvents.append(item);
    }
  }

  function renderExecutionStatus(payload) {
    const job = normalizedJob(payload);
    const reportedStatus = executionStatusName(job);
    const result = firstRecord(job.result);
    // A failed create-project attempt is retryable only after the server has
    // confirmed a destination ID. Without that evidence, a retry could create
    // a duplicate project if the original API response was lost.
    const status =
      reportedStatus === "failed" && result.resumable !== true
        ? "unknown"
        : reportedStatus;
    const terminal = ["succeeded", "failed", "blocked", "unknown"].includes(status);
    const progressEvents = Array.isArray(job.progress) ? job.progress : [];
    const latestEvent = progressEvents.at(-1);
    const progress = !Array.isArray(job.progress) && job.progress && typeof job.progress === "object" ? job.progress : {};
    const phase = stringValue(firstDefined(latestEvent?.section, progress.phase, job.phase), "Import").replaceAll("-", " ");
    dom.executionProgress.hidden = false;
    dom.executionProgressHeading.textContent =
      status === "succeeded"
        ? "Import finished"
        : status === "unknown"
          ? "Outcome needs inspection"
        : status === "failed"
          ? "Import stopped"
          : status === "blocked"
            ? "Import blocked"
            : phase.charAt(0).toUpperCase() + phase.slice(1);
    dom.executionStatusPill.textContent =
      status === "unknown"
        ? "Inspect first"
        : status.charAt(0).toUpperCase() + status.slice(1);
    dom.executionStatusPill.dataset.status = status;
    const statusMessage = firstDefined(job.message, latestEvent?.message, progress.message, result.error, job.error?.message);
    dom.executionStatusMessage.textContent =
      typeof statusMessage === "string" && statusMessage.trim() !== ""
        ? statusMessage
        : terminal
          ? status === "succeeded"
            ? "HacknPlan creation and verification finished."
            : status === "unknown"
              ? "The destination project is not confirmed. Inspect HacknPlan and local state before any retry."
            : "Review the result and local reports before resuming this exact plan."
          : "The importer is working through the saved plan.";
    const percentage = progressValue(job, status);
    if (percentage === null) dom.executionProgressBar.removeAttribute("value");
    else dom.executionProgressBar.value = percentage;
    appendExecutionEvents(job);

    if (!terminal) {
      scheduleExecutionPoll();
      return;
    }
    clearExecutionPolling();
    state.executionActive = false;
    state.executionTerminal = status;
    renderExecutionResult(job, status);
    renderExecutionPanel();
  }

  function firstRecord(...values) {
    return values.find((value) => value && typeof value === "object" && !Array.isArray(value)) ?? {};
  }

  function countSummary(label, record) {
    const entries = Object.entries(record)
      .filter(([, value]) => Number.isFinite(Number(value)) && Number(value) > 0)
      .slice(0, 12)
      .map(([key, value]) => `${key.replaceAll(/([A-Z])/gu, " $1").toLowerCase()} ${String(value)}`);
    return entries.length === 0 ? `${label}: none` : `${label}: ${entries.join(", ")}`;
  }

  function renderExecutionResult(job, status) {
    const result = firstRecord(job.result, job.summary, job.importResult);
    const destinationProjectId = firstDefined(
      job.destinationProjectId,
      result.destinationProjectId,
      result.projectId,
    );
    const created = firstRecord(job.created, result.created);
    const reused = firstRecord(job.reused, result.reused);
    dom.executionResult.replaceChildren();
    const heading = document.createElement("strong");
    heading.textContent =
      status === "succeeded"
        ? `Destination project ${destinationProjectId === undefined || destinationProjectId === null ? "created" : `#${String(destinationProjectId)}`}`
        : destinationProjectId === undefined || destinationProjectId === null
          ? "No confirmed destination project ID was returned"
          : `Resume state points to destination project #${String(destinationProjectId)}`;
    const createdLine = document.createElement("p");
    createdLine.textContent = countSummary("Created", created);
    const reusedLine = document.createElement("p");
    reusedLine.textContent = countSummary("Reused", reused);
    dom.executionResult.append(heading, createdLine, reusedLine);
    dom.executionResult.hidden = false;
  }

  dom.chooseFileButton.addEventListener("click", (event) => {
    event.stopPropagation();
    dom.archiveInput.click();
  });
  dom.dropZone.addEventListener("click", () => dom.archiveInput.click());
  dom.dropZone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      dom.archiveInput.click();
    }
  });
  dom.archiveInput.addEventListener("change", () => uploadArchive(dom.archiveInput.files?.[0]));
  dom.replaceArchiveButton.addEventListener("click", () => dom.archiveInput.click());

  for (const eventName of ["dragenter", "dragover"]) {
    dom.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dom.dropZone.classList.add("is-dragging");
    });
  }
  for (const eventName of ["dragleave", "drop"]) {
    dom.dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dom.dropZone.classList.remove("is-dragging");
    });
  }
  dom.dropZone.addEventListener("drop", (event) => uploadArchive(event.dataTransfer?.files?.[0]));

  dom.applyRecipeButton.addEventListener("click", applyRequestedRecipe);
  dom.projectNameInput.addEventListener("input", () => {
    dom.projectNameInput.setAttribute(
      "aria-invalid",
      String(dom.projectNameInput.value.trim() === ""),
    );
  });
  dom.applyIdFilterButton.addEventListener("click", () => applyIdFilter());
  dom.ticketIdFilter.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      applyIdFilter();
    }
  });
  dom.applyStageButton.addEventListener("click", () => applyBulkStage());
  dom.ticketSearch.addEventListener("input", () => {
    state.search = normalizedName(dom.ticketSearch.value);
    renderTable();
  });
  dom.includeAllButton.addEventListener("click", () => {
    for (const item of state.workItems) item.included = boardIsIncluded(item.boardId);
    renderTable();
    showToast("All tickets on included boards are selected.");
  });
  dom.includeNoneButton.addEventListener("click", () => {
    for (const item of state.workItems) item.included = false;
    renderTable();
    showToast("All tickets are excluded. Your edits are still preserved.");
  });
  dom.includeAllPeopleButton.addEventListener("click", () => {
    for (const user of state.users) user.included = true;
    renderPeople();
    renderSelectionSummary();
    showToast("All source project users are selected for this import.");
  });
  dom.includeNoPeopleButton.addEventListener("click", () => {
    for (const user of state.users) user.included = false;
    renderPeople();
    renderSelectionSummary();
    showToast("No source project users will be added or assigned.");
  });
  dom.restoreAssignmentsCheckbox.addEventListener("change", () => {
    state.includeAssignments = dom.restoreAssignmentsCheckbox.checked;
    renderPeople();
    renderSelectionSummary();
    showToast(
      state.includeAssignments
        ? "Ticket assignments will be restored for selected people."
        : "All imported tickets will be unassigned.",
    );
  });
  dom.generatePlanButton.addEventListener("click", generatePlan);
  dom.returnToPlanButton.addEventListener("click", () => {
    if (state.executionActive || state.executionTerminal !== null) return;
    setView("curate");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
  dom.executePlanButton.addEventListener("click", openExecuteDialog);
  dom.executeForm.addEventListener("submit", executePlan);
  dom.confirmProjectName.addEventListener("input", updateExecuteConfirmation);
  dom.confirmAcknowledgement.addEventListener("change", updateExecuteConfirmation);
  dom.closeExecuteDialogButton.addEventListener("click", closeExecuteDialog);
  dom.cancelExecuteButton.addEventListener("click", closeExecuteDialog);
  dom.executeDialog.addEventListener("click", (event) => {
    if (event.target === dom.executeDialog) closeExecuteDialog();
  });
  dom.executeDialog.addEventListener("cancel", (event) => {
    if (dom.confirmExecuteButton.getAttribute("aria-busy") === "true") event.preventDefault();
  });

  dom.editForm.addEventListener("submit", saveEditor);
  dom.closeDialogButton.addEventListener("click", closeEditor);
  dom.cancelEditButton.addEventListener("click", closeEditor);
  dom.editDialog.addEventListener("click", (event) => {
    if (event.target === dom.editDialog) closeEditor();
  });
  dom.editDialog.addEventListener("close", () => {
    state.editingId = null;
  });

  window.addEventListener("beforeunload", (event) => {
    if (!state.executionActive) return;
    event.preventDefault();
    event.returnValue = "";
  });

  setView("upload");
})();
