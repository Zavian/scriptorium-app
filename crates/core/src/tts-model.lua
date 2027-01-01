-- Puts a model from Scriptorium on the table. A model that came from the same map before is
-- replaced where it stands, at the size and turn it has now. When it is known how many tiles wide
-- the map is, it gets the size at which one of them is a square of the table's grid instead.
local UNIT = 39.37008 -- what TTS itself gives a .glb
local before = madeBefore(job.memo)

local where
local replaced = before ~= nil -- asked now: a destroyed object equals nil
if before then
  local at, turn, size = before.getPosition(), before.getRotation(), before.getScale()
  where = place(at.x, at.y, at.z, turn.x, turn.y, turn.z, size.x, size.y, size.z)
  before.destruct()
else
  where = place(0, tableTop() + 0.01, 0, 0, 0, 0, 1.5, 1.5, 1.5)
end

-- The next frame, so the old model has let go of its file.
Wait.frames(function()
  local id = newId()
  local object = spawnObjectJSON({ json = JSON.encode({
    Name = 'Custom_Object', Nickname = job.title, Memo = job.memo, Locked = true, HierarchyId = id, Transform = where, LuaScript = job.script,
    Model = { Source = job.source, UnitScale = UNIT, AutomaticCollider = false },
    -- Its own shape is what minis stand on; the collider TTS makes by itself is a box.
    ChildObjects = { {
      Name = 'Custom_Object', Nickname = 'Collider', HierarchyId = newId(), Transform = place(0, 0, 0, 0, 0, 0, UNIT, UNIT, UNIT),
      Collider = { Kind = 10, Size = { x = 1, y = 1, z = 1 }, Radius = 0.5, Height = 2.0, IsTrigger = false, NonConvex = true, MeshSource = { ModelId = id, SourceNode = 0 } },
    } },
  }) })
  Wait.condition(function()
    local size = object.getBoundsNormalized().size
    if size.x < 0.01 then return say({ error = 'TTS could not open the model' }) end
    local tile, by = nil, 1
    if job.across then
      tile = job.tile or Grid.sizeX
      by = job.across * tile / size.x
      local now = object.getScale()
      object.setScale({ now.x * by, now.y * by, now.z * by })
    end
    say({ ok = true, replaced = replaced, wide = size.x * by, deep = size.z * by, tile = tile })
  end, function() return object.isDestroyed() or not object.loading_custom end, 20, function() say({ error = 'TTS took too long to open the model' }) end)
end, 2)
