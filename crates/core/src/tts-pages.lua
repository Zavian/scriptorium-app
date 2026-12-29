-- Puts pages of handouts on the table, as tiles to pick up. A page that is there already is
-- replaced where it lies, at the size and turn it has now.
local SCALE, HIGH, GAP = 3, 6, 0.5 -- a tile of this scale is this high, however wide it is

--- The top of whatever lies there, so a page is never under a map.
local function topAt(x, z)
  local top = 1
  for _, hit in ipairs(Physics.cast({ origin = { x, 100, z }, direction = { 0, -1, 0 }, type = 3, size = { HIGH, 1, HIGH }, max_distance = 200 })) do
    top = math.max(top, hit.point.y)
  end
  return top
end

local all, replaced = -GAP, 0
for _, page in ipairs(job.pages) do
  page.before = madeBefore(page.memo)
  if not page.before then all = all + page.wide * HIGH + GAP end
end
local left = -all / 2
for _, page in ipairs(job.pages) do
  if page.before then
    local at, turn, size = page.before.getPosition(), page.before.getRotation(), page.before.getScale()
    page.where, page.locked = place(at.x, at.y, at.z, turn.x, turn.y, turn.z, size.x, size.y, size.z), page.before.getLock()
    replaced = replaced + 1
    page.before.destruct()
  else
    local x = left + page.wide * HIGH / 2
    page.where = place(x, topAt(x, 0) + 0.5, 0, 0, 0, 0, SCALE, 1, SCALE)
    left = left + page.wide * HIGH + GAP
  end
end

Wait.frames(function()
  local made = {}
  for i, page in ipairs(job.pages) do
    made[i] = spawnObjectJSON({ json = JSON.encode({
      Name = 'Custom_Tile', Nickname = page.title, Memo = page.memo, Locked = page.locked or false, HierarchyId = newId(), Transform = page.where,
      CustomImage = { ImageURL = page.picture, ImageSecondaryURL = page.picture, ImageScalar = 1.0, WidthScale = 0.0, CustomTile = { Type = 0, Thickness = 0.1, Stackable = false, Stretch = true } },
    }) })
  end
  Wait.condition(function() say({ ok = true, pages = #made, replaced = replaced == #made }) end, function()
    for _, object in ipairs(made) do
      if not object.isDestroyed() and object.loading_custom then return false end
    end
    return true
  end, 20, function() say({ error = 'TTS took too long to open the pictures' }) end)
end, 2)
