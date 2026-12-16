const mazeRecords = (() => {
  let opening;

  function database() {
    if (!opening) {
      opening = new Promise((resolve, reject) => {
        const request = indexedDB.open("maze-runner-saves", 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore("mazes", { keyPath: "id" });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      }).catch(error => {
        opening = null;
        throw error;
      });
    }
    return opening;
  }

  async function read(key) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const store = db.transaction("mazes", "readonly").objectStore("mazes");
      const request = key === undefined ? store.getAll() : store.get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function save(maze, nickname, time) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("mazes", "readwrite");
      const store = tx.objectStore("mazes");
      const lookup = store.get(maze.id);
      let result;

      lookup.onsuccess = () => {
        const entry = lookup.result ?? { ...maze, scores: [], savedAt: Date.now() };
        if (!entry.background && maze.background) entry.background = maze.background;
        let improved = false;
        if (time !== null) {
          const normalized = nickname.toLowerCase();
          const index = entry.scores.findIndex(score => score.nickname.toLowerCase() === normalized);
          if (index === -1 || time < entry.scores[index].time) {
            const score = { nickname, time };
            if (index === -1) entry.scores.push(score);
            else entry.scores[index] = score;
            entry.scores.sort((a, b) => a.time - b.time);
            improved = true;
          }
        }
        store.put(entry);
        result = { entry, improved };
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function remove(id) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("mazes", "readwrite");
      tx.objectStore("mazes").delete(id);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  }

  return { read, save, remove };
})();
